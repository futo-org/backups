package main

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/restic/restic/internal/backend"
	"github.com/restic/restic/internal/restic"
)

type delayedCloud struct {
	backend.Backend
	started chan backend.FileType
	unblock chan struct{}
	offline bool
}

func (b *delayedCloud) Save(ctx context.Context, h backend.Handle, rd backend.RewindReader) error {
	select {
	case b.started <- h.Type:
	case <-ctx.Done():
		return ctx.Err()
	}
	select {
	case <-b.unblock:
	case <-ctx.Done():
		return ctx.Err()
	}
	if b.offline {
		return errors.New("offline")
	}
	return nil
}

func testObject(t *testing.T, s *staging, kind backend.FileType, body string) backend.Handle {
	t.Helper()
	data := []byte(body)
	h := backend.Handle{Type: kind, Name: restic.Hash(data).String()}
	if err := s.Save(t.Context(), h, backend.NewByteReader(data, nil)); err != nil {
		t.Fatal(err)
	}
	return h
}

func TestCacheOverlapsCaptureAndKeepsLocalCopy(t *testing.T) {
	b := &delayedCloud{started: make(chan backend.FileType, 10), unblock: make(chan struct{})}
	s := &staging{Backend: b, dir: t.TempDir(), locked: t.Context()}
	stop := s.startUploads(t.Context())
	defer stop()
	testObject(t, s, backend.IndexFile, "index")
	h := testObject(t, s, backend.PackFile, "first")
	select {
	case kind := <-b.started:
		if kind != backend.PackFile {
			t.Fatal("metadata published during capture")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("upload did not start while capturing")
	}
	testObject(t, s, backend.SnapshotFile, "snapshot")
	testObject(t, s, backend.PackFile, "second")
	s.mu.Lock()
	before := s.Uploaded
	s.mu.Unlock()
	if before != 0 {
		t.Fatal("counted unconfirmed data")
	}
	close(b.unblock)
	deadline := time.Now().Add(3 * time.Second)
	for {
		s.mu.Lock()
		uploaded := s.Uploaded
		s.mu.Unlock()
		if uploaded == 11 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("wrong upload count", uploaded)
		}
		time.Sleep(time.Millisecond)
	}
	stop()
	if len(b.started) != 1 || <-b.started != backend.PackFile {
		t.Fatal("metadata was sent early")
	}
	if body, err := os.ReadFile(s.path(h)); err != nil || string(body) != "first" || s.Objects[1].Remote {
		t.Fatal("lost cached pack")
	}
}

func TestCloudFailureDoesNotBlockCapture(t *testing.T) {
	b := &delayedCloud{started: make(chan backend.FileType, 3), unblock: make(chan struct{}), offline: true}
	close(b.unblock)
	s := &staging{Backend: b, dir: t.TempDir(), locked: t.Context()}
	stop := s.startUploads(t.Context())
	defer stop()
	for i := 0; i < 30; i++ {
		testObject(t, s, backend.PackFile, string([]byte{byte(i)}))
	}
	select {
	case <-b.started:
	case <-time.After(3 * time.Second):
		t.Fatal("no upload attempted")
	}
	stop()
	if s.Uploaded != 0 || s.Cached != 30 || len(s.Objects) != 30 {
		t.Fatal("failed uploads affected capture")
	}
}

func TestDirectStorageCountsOnlyConfirmedBackupObjects(t *testing.T) {
	b := &delayedCloud{started: make(chan backend.FileType, 5), unblock: make(chan struct{})}
	close(b.unblock)
	s := &directStorage{Backend: b}
	save := func(kind backend.FileType) error {
		return s.Save(t.Context(), backend.Handle{Type: kind}, backend.NewByteReader([]byte("data"), nil))
	}
	for _, kind := range []backend.FileType{backend.LockFile, backend.PackFile, backend.IndexFile, backend.SnapshotFile} {
		if err := save(kind); err != nil {
			t.Fatal(err)
		}
	}
	b.offline = true
	if save(backend.PackFile) == nil || s.uploaded != 12 {
		t.Fatal("counted a lock or failed request", s.uploaded)
	}
}

func (b *delayedCloud) Properties() backend.Properties { return backend.Properties{Connections: 1} }

func TestBackgroundAndSpillShareConnectionLimit(t *testing.T) {
	t.Setenv("FUTO_UPLOAD_CONNECTIONS", "1")
	b := &delayedCloud{started: make(chan backend.FileType, 2), unblock: make(chan struct{})}
	s := &staging{Backend: reliableStorage(b), dir: t.TempDir(), locked: t.Context(), limit: 5}
	stop := s.startUploads(t.Context())
	defer stop()
	testObject(t, s, backend.PackFile, "first")
	select {
	case <-b.started:
	case <-time.After(3 * time.Second):
		t.Fatal("background save never started")
	}
	done := make(chan error, 1)
	go func() {
		data := []byte("spill")
		done <- s.Save(t.Context(), backend.Handle{Type: backend.PackFile, Name: restic.Hash(data).String()}, backend.NewByteReader(data, nil))
	}()
	select {
	case <-b.started:
		close(b.unblock)
		t.Fatal("spill exceeded connection limit")
	case <-time.After(100 * time.Millisecond):
	}
	close(b.unblock)
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("blocked spill")
	}
}
func (b *delayedCloud) IsPermanentError(err error) bool { return false }
