package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"github.com/restic/restic/internal/backend"
	"github.com/restic/restic/internal/backend/rest"
	"github.com/restic/restic/internal/data"
	"github.com/restic/restic/internal/restic"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestStorageRetry(t *testing.T) {
	for _, status := range []int{503, 507} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			var attempts atomic.Int32
			payload := []byte("test data")
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == "DELETE" {
					w.WriteHeader(404)
					return
				}
				body, _ := io.ReadAll(r.Body)
				if !bytes.Equal(body, payload) {
					t.Error("incomplete request")
				}
				if attempts.Add(1) == 1 || status == 507 {
					w.WriteHeader(status)
					return
				}
				w.WriteHeader(200)
			}))
			defer server.Close()
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			cfg, err := rest.ParseConfig("rest:" + server.URL)
			if err != nil {
				t.Fatal(err)
			}
			be, err := rest.Open(ctx, *cfg, server.Client().Transport, func(string, ...any) {})
			if err != nil {
				t.Fatal(err)
			}
			defer be.Close()
			err = reliableStorage(be).Save(ctx, backend.Handle{Type: backend.PackFile, Name: restic.Hash(payload).String()}, backend.NewByteReader(payload, nil))
			if status == 503 && (err != nil || attempts.Load() != 2) {
				t.Fatal(attempts.Load(), err)
			}
			if status == 507 && (err == nil || attempts.Load() != 1 || failureCode(ctx, err) != "http-507") {
				t.Fatal(attempts.Load(), err)
			}
		})
	}
}

func TestInternalCancellationKeepsStorageFailure(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	if failureCode(ctx, context.Canceled) != "storage" {
		t.Fatal("internal error marked as user cancellation")
	}
	cancel()
	if failureCode(ctx, context.Canceled) != "cancelled" {
		t.Fatal("missed explicit cancellation")
	}
	_, dir, pw := newRepo(t)
	repo := reopen(t, dir, pw, true)
	_, err := capture(t.Context(), repo, testID, false, nil, func(c *captureState) error {
		return c.put(c.root+"/"+testPayload, io.LimitReader(rand.Reader, 32<<20))
	})
	if err == nil || err.Error() != "storage unavailable" || failureCode(t.Context(), err) != "storage" {
		t.Fatal("lost original upload error", err)
	}
}

func TestReusesDataAfterInterruptedFirstStream(t *testing.T) {
	repo, dir, pw := newRepo(t)
	buf := make([]byte, 12<<20)
	rand.Read(buf)
	_, err := capture(t.Context(), repo, testID, false, nil, func(c *captureState) error {
		c.checkpointSize = 4 << 20
		if err := c.serve(fixture(1, buf)); err != nil {
			return err
		}
		return disconnected
	})
	if !errors.Is(err, disconnected) {
		t.Fatal(err)
	}
	reopened := reopen(t, dir, pw, false)
	count := 0
	if err = data.ForAllSnapshots(t.Context(), reopened, reopened, nil, func(restic.ID, *data.Snapshot, error) error { count++; return nil }); err != nil || count != 0 {
		t.Fatal(count, err)
	}
	res, err := capture(t.Context(), reopened, testID, false, nil, func(c *captureState) error {
		if c.parent != nil {
			t.Fatal("unfinished stream used as device backup")
		}
		return c.serve(fixture(1, buf))
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("retry added %d for %d-byte payload", res.Added, len(buf))
	if res.Added > 5<<20 {
		t.Fatal("lost completed checkpoints")
	}
	localCLI(t, dir, pw)("check", "--read-data")
}
