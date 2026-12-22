package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/restic/restic/internal/backend"
	"github.com/restic/restic/internal/backend/local"
	"github.com/restic/restic/internal/repository"
	"github.com/restic/restic/internal/restic"
)

type cloudFault struct {
	backend.Backend
	fail             atomic.Bool
	packs            atomic.Int32
	loseConfirmation atomic.Bool
}

func (f *cloudFault) Save(ctx context.Context, h backend.Handle, r backend.RewindReader) error {
	if f.fail.Load() && h.Type == backend.IndexFile {
		return errors.New("offline")
	}
	err := f.Backend.Save(ctx, h, r)
	if err == nil && h.Type == backend.PackFile {
		f.packs.Add(1)
	}
	return err
}

func (f *cloudFault) Load(ctx context.Context, h backend.Handle, length int, offset int64, fn func(io.Reader) error) error {
	if h.Type == backend.SnapshotFile && f.loseConfirmation.Swap(false) {
		return errors.New("connection closed")
	}
	return f.Backend.Load(ctx, h, length, offset, fn)
}

func stagedRepo(t *testing.T, b backend.Backend, dir, pw string, limit int64) (*staging, *repository.Repository) {
	t.Helper()
	s := &staging{Backend: b, dir: dir, locked: t.Context(), limit: limit}
	repo, err := repository.New(s, repository.Options{PackSize: repository.MinPackSize})
	if err != nil {
		t.Fatal(err)
	}
	if err = repo.SearchKey(t.Context(), pw, 20, ""); err != nil {
		t.Fatal(err)
	}
	return s, repo
}

func TestCacheSpillAndReplay(t *testing.T) {
	for _, name := range []string{"local", "switch", "low", "parallel"} {
		t.Run(name, func(t *testing.T) {
			ctx := t.Context()
			_, dir, pw := newRepo(t)
			cfg := local.NewConfig()
			cfg.Path = dir
			remote, err := local.Open(ctx, cfg, func(string, ...any) {})
			if err != nil {
				t.Fatal(err)
			}
			defer remote.Close()
			b := &cloudFault{Backend: remote}
			cache := t.TempDir()
			s, repo := stagedRepo(t, b, cache, pw, map[string]int64{"switch": 13 << 20, "low": 1 << 20}[name])
			if err = repo.LoadIndex(ctx, nil); err != nil {
				t.Fatal(err)
			}
			if name == "local" {
				var lost context.CancelFunc
				s.locked, lost = context.WithCancel(ctx)
				lost()
			}
			var stop func()
			if name == "parallel" {
				stop = s.startUploads(ctx)
				defer stop()
			}
			payload := make([]byte, 26<<20)
			rand.Read(payload)
			res, err := capture(ctx, repo, testID, false, s, func(c *captureState) error {
				c.checkpointSize = 6 << 20
				if err := c.serve(fixture(1, payload)); err != nil {
					return err
				}
				if err := c.flush(nil); err != nil {
					return err
				}
				if stop != nil {
					deadline := time.Now().Add(5 * time.Second)
					for b.packs.Load() == 0 && time.Now().Before(deadline) {
						time.Sleep(time.Millisecond)
					}
					if b.packs.Load() == 0 {
						t.Fatal("no concurrent upload before capture ended")
					}
				}
				var back bytes.Buffer
				if err := c.writeTo(c.files[c.root+"/"+testPayload], &back); err != nil {
					return err
				}
				if !bytes.Equal(back.Bytes(), payload) {
					return invalid
				}
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
			if stop != nil {
				stop()
			}
			if err = s.seal(res, repo.Config().ID, testID); err != nil {
				t.Fatal(err)
			}
			cached := 0
			var streamed int64
			var total int32
			for _, obj := range s.Objects {
				if obj.Handle.Type == backend.PackFile {
					total++
				}
				if obj.Remote {
					streamed += obj.Size
				}
				if obj.Handle.Type == backend.PackFile && !obj.Remote {
					cached++
				}
			}
			if s.Streamed != streamed || s.Uploaded < streamed || s.Uploaded > s.Cached+streamed {
				t.Fatal("incorrect cloud totals", s.Uploaded, streamed, s.Streamed)
			}
			t.Logf("cached %d packs, streamed %d", cached, b.packs.Load())
			if (name == "local") != (b.packs.Load() == 0) || (name == "low" && (!s.Spilled || s.Cached > s.limit)) || (name != "low" && cached == 0) {
				t.Fatal("wrong cache placement")
			}
			noSnapshot := func() {
				if err := b.List(ctx, backend.SnapshotFile, func(backend.FileInfo) error { return invalid }); err != nil {
					t.Fatal("premature snapshot", err)
				}
			}
			noSnapshot()
			replay := func() (result, error) {
				s, repo := stagedRepo(t, b, cache, pw, 0)
				return s.upload(ctx, repo, testID)
			}
			b.fail.Store(true)
			if _, err := replay(); err == nil {
				t.Fatal("upload should fail")
			}
			noSnapshot()
			transferred := b.packs.Load()
			if transferred != total {
				t.Fatal("cloud packs were sent twice", transferred, total)
			}
			b.fail.Store(false)
			if name == "switch" {
				for _, obj := range s.Objects {
					if !obj.Remote {
						continue
					}
					file := filepath.Join(dir, "data", obj.Handle.Name[:2], obj.Handle.Name)
					if err := os.Rename(file, file+".unavailable"); err != nil {
						t.Fatal(err)
					}
					if _, err := replay(); !errors.Is(err, incomplete) {
						t.Fatal("missing streamed pack", err)
					}
					noSnapshot()
					if err := os.Rename(file+".unavailable", file); err != nil {
						t.Fatal(err)
					}
					break
				}
			}
			b.loseConfirmation.Store(true)
			if _, err := replay(); err == nil {
				t.Fatal("missing cloud confirmation")
			}
			if b.loseConfirmation.Load() {
				t.Fatal("failed before saving snapshot")
			}
			for i := 0; i < 2; i++ {
				got, err := replay()
				if err != nil || got != res || transferred != b.packs.Load() {
					t.Fatal("replay", got, err, b.packs.Load())
				}
			}
			localCLI(t, dir, pw)("check", "--read-data")
			out := t.TempDir()
			localCLI(t, dir, pw)("restore", res.Snapshot, "--target", out, "--verify")
			raw, err := os.ReadFile(filepath.Join(out, "ready", base, testID, testPayload))
			if err != nil || !bytes.Equal(raw, payload) {
				t.Fatal("restored bytes differ", err)
			}
		})
	}
}

func TestRejectChangedCacheFile(t *testing.T) {
	payload := []byte("encrypted payload")
	s := &staging{dir: t.TempDir(), locked: t.Context()}
	h := backend.Handle{Type: backend.PackFile, Name: restic.Hash(payload).String()}
	if err := s.Save(t.Context(), h, backend.NewByteReader(payload, nil)); err != nil {
		t.Fatal(err)
	}
	payload[0]++
	if err := os.WriteFile(s.path(h), payload, 0600); err != nil {
		t.Fatal(err)
	}
	if !errors.Is(s.send(t.Context(), s.Objects[0]), invalid) {
		t.Fatal("accepted modified file")
	}
}

type partialWrite struct {
	backend.RewindReader
	failed bool
}

func (r *partialWrite) Read(p []byte) (int, error) {
	if !r.failed {
		r.failed = true
		n, _ := r.RewindReader.Read(p[:1])
		return n, syscall.ENOSPC
	}
	return r.RewindReader.Read(p)
}

type exactSink struct {
	backend.Backend
	bytes.Buffer
}

func (b *exactSink) Save(_ context.Context, _ backend.Handle, rd backend.RewindReader) error {
	_, err := io.Copy(&b.Buffer, rd)
	return err
}

func TestCacheRewindsAfterPartialWrite(t *testing.T) {
	sink := new(exactSink)
	s := &staging{Backend: sink, dir: t.TempDir(), locked: t.Context()}
	payload := []byte("A complete encrypted pack")
	h := backend.Handle{Type: backend.PackFile, Name: restic.Hash(payload).String()}
	rd := &partialWrite{RewindReader: backend.NewByteReader(payload, nil)}
	if err := s.Save(t.Context(), h, rd); err != nil {
		t.Fatal(err)
	}
	files, err := os.ReadDir(s.dir)
	if !rd.failed || !s.Spilled || !bytes.Equal(payload, sink.Bytes()) || len(files) != 0 || err != nil {
		t.Fatal("did not replay the entire file", err)
	}
}

func TestMetadataBudgetAndReplacement(t *testing.T) {
	dir := t.TempDir()
	s := &staging{dir: dir, limit: 128 << 10}
	c := &captureState{ctx: t.Context(), cache: dir, root: base + testID, staging: s, files: map[string]*entry{}}
	manifest := c.root + "/Manifest.db"
	payload := bytes.Repeat([]byte("m"), 32<<10)
	put := func() {
		t.Helper()
		if err := c.put(manifest, bytes.NewReader(payload)); err != nil {
			t.Fatal(err)
		}
	}
	put()
	shared := c.root + "/Manifest.db.copy"
	if err := c.move(manifest, shared, true); err != nil {
		t.Fatal(err)
	}
	for range 12 {
		put()
	}
	if s.metadataBytes != 2*int64(len(payload)) || s.room(80<<10) {
		t.Fatal("wrong live metadata usage", s.metadataBytes)
	}
	if b, err := c.read(c.files[shared], 1<<20); err != nil || !bytes.Equal(b, payload) {
		t.Fatal("copied metadata lost", err)
	}
	s.Cached = 32 << 10
	if err := c.put(manifest, bytes.NewReader(bytes.Repeat(payload, 3))); !errors.Is(err, syscall.ENOSPC) {
		t.Fatal("larger than remaining budget", err)
	}
	if s.metadataBytes != 2*int64(len(payload)) {
		t.Fatal("failed write leaked budget")
	}
	if err := c.move(shared, c.root+"/Manifest.db.renamed", false); err != nil {
		t.Fatal(err)
	}
	c.remove(c.root)
	files, err := os.ReadDir(dir)
	if err != nil || len(files) != 0 || s.metadataBytes != 0 {
		t.Fatal("obsolete metadata", files, s.metadataBytes, err)
	}
	s.reserve = 1 << 62
	if err := c.put(manifest, bytes.NewReader(payload)); !errors.Is(err, syscall.ENOSPC) {
		t.Fatal("reserve not enforced", err)
	}
}

func TestParentMetadataRespectsRemainingSpace(t *testing.T) {
	repo, _, _ := newRepo(t)
	body := bytes.Repeat([]byte("encrypted manifest"), 1<<16)
	_, err := capture(t.Context(), repo, testID, true, nil, func(c *captureState) error {
		if err := c.serve(fixture(1, []byte("payload"))); err != nil {
			return err
		}
		return c.put(c.root+"/Manifest.db", bytes.NewReader(body))
	})
	if err != nil {
		t.Fatal(err)
	}
	s := &staging{dir: t.TempDir(), limit: 2 << 20}
	s.Cached = s.limit - (64 << 10)
	_, err = capture(t.Context(), repo, testID, false, s, func(*captureState) error {
		t.Fatal("started device transfer without room for parent manifest")
		return nil
	})
	if !errors.Is(err, syscall.ENOSPC) || failureCode(t.Context(), err) != "local-space" {
		t.Fatal("expected local-space error", err)
	}
	if files, err := os.ReadDir(s.dir); err != nil || len(files) != 0 || s.metadataBytes != 0 {
		t.Fatal("left partial metadata", files, s.metadataBytes, err)
	}
	s.Cached = 0
	_, err = capture(t.Context(), repo, testID, false, s, func(c *captureState) error {
		if s.metadataBytes < int64(len(body)) {
			t.Fatal("parent size not accounted for")
		}
		return c.serve(fixture(2, nil))
	})
	if err != nil {
		t.Fatal("retry with space failed", err)
	}
}
