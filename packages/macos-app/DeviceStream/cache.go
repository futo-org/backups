package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"

	"github.com/restic/restic/internal/backend"
	"github.com/restic/restic/internal/restic"
)

type stagedObject struct {
	Handle backend.Handle
	Size   int64
	Remote bool
}

type manifest struct {
	result
	Repository, Device         string
	Objects                    []stagedObject
	Cached, Uploaded, Streamed int64
	Spilled                    bool
}

type staging struct {
	backend.Backend
	dir            string
	reserve, limit int64
	metadataBytes  int64
	locked         context.Context
	mu             sync.Mutex
	wake           chan struct{}
	next           int
	manifest
}

func newStaging(be backend.Backend, dir string) (*staging, error) {
	s := &staging{Backend: be, dir: dir}
	for key, dest := range map[string]*int64{"FUTO_CACHE_RESERVE_BYTES": &s.reserve, "FUTO_CACHE_LIMIT_BYTES": &s.limit} {
		n, err := strconv.ParseInt(os.Getenv(key), 10, 64)
		if err != nil || n < 0 {
			return nil, invalid
		}
		*dest = n
	}
	return s, nil
}

func (s *staging) Unwrap() backend.Backend { return s.Backend }

func (s *staging) path(h backend.Handle) string {
	return filepath.Join(s.dir, h.Type.String()+"-"+h.Name)
}

func (s *staging) room(n int64) bool {
	if s.limit > 0 && n > s.limit-s.Cached-s.metadataBytes {
		return false
	}
	var fs syscall.Statfs_t
	if syscall.Statfs(s.dir, &fs) != nil || fs.Bsize <= 0 {
		return false
	}
	return uint64(fs.Bavail)*uint64(fs.Bsize) >= uint64(n)+uint64(s.reserve)
}

func stageFile(name string, rd io.Reader, size int64, digest string) error {
	f, err := os.CreateTemp(filepath.Dir(name), ".stage-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), rd)
	if err == nil && (n != size || digest != "" && hex.EncodeToString(h.Sum(nil)) != digest) {
		err = invalid
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), name)
}

func (s *staging) Save(ctx context.Context, h backend.Handle, rd backend.RewindReader) error {
	if h.Type != backend.PackFile && h.Type != backend.IndexFile && h.Type != backend.SnapshotFile {
		return s.Backend.Save(ctx, h, rd)
	}
	if _, err := restic.ParseID(h.Name); err != nil || rd.Length() <= 0 {
		return invalid
	}
	obj := stagedObject{Handle: h, Size: rd.Length()}
	s.mu.Lock()
	if ctx.Err() != nil {
		s.mu.Unlock()
		return ctx.Err()
	}
	if (h.Type != backend.PackFile || !s.Spilled) && s.room(obj.Size) {
		err := stageFile(s.path(h), rd, obj.Size, h.Name)
		if err == nil {
			s.remember(obj)
			s.mu.Unlock()
			return nil
		}
		if h.Type != backend.PackFile || (!errors.Is(err, syscall.ENOSPC) && !errors.Is(err, syscall.EDQUOT)) {
			s.mu.Unlock()
			return err
		}
		if err = rd.Rewind(); err != nil {
			s.mu.Unlock()
			return err
		}
	}
	if h.Type != backend.PackFile {
		s.mu.Unlock()
		return syscall.ENOSPC
	}
	if !s.Spilled {
		s.Spilled = true
		report(map[string]any{"spilled": true})
	}
	s.mu.Unlock()
	if s.locked.Err() != nil {
		return lockLost
	}
	transfer, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(s.locked, cancel)
	defer stop()
	defer cancel()
	if err := s.Backend.Save(transfer, h, rd); err != nil {
		return err
	}
	obj.Remote = true
	s.mu.Lock()
	s.remember(obj)
	s.mu.Unlock()
	return nil
}

func (s *staging) Load(ctx context.Context, h backend.Handle, length int, offset int64, fn func(io.Reader) error) error {
	if h.Type == backend.PackFile || h.Type == backend.SnapshotFile {
		if _, err := restic.ParseID(h.Name); err != nil {
			return invalid
		}
		f, err := os.Open(s.path(h))
		if err == nil {
			defer f.Close()
			info, err := f.Stat()
			if err != nil {
				return err
			}
			size := info.Size() - offset
			if offset < 0 || size < 0 || length < 0 || int64(length) > size {
				return invalid
			}
			if length > 0 {
				size = int64(length)
			}
			return fn(io.NewSectionReader(f, offset, size))
		}
		if !os.IsNotExist(err) {
			return err
		}
	}
	return s.Backend.Load(ctx, h, length, offset, fn)
}

func (s *staging) seal(r result, repository, device string) error {
	s.result = r
	s.Repository = repository
	s.Device = deviceTag(device)
	raw, err := json.Marshal(s.manifest)
	if err != nil {
		return err
	}
	if !s.room(int64(len(raw))) {
		return syscall.ENOSPC
	}
	dir, err := os.Open(s.dir)
	if err != nil {
		return err
	}
	defer dir.Close()
	if err = dir.Sync(); err != nil {
		return err
	}
	if err = stageFile(filepath.Join(s.dir, "ready.json"), bytes.NewReader(raw), int64(len(raw)), ""); err != nil {
		return err
	}
	return dir.Sync()
}
