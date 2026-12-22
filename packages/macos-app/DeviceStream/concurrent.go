package main

import (
	"context"
	"sync"
	"time"

	"github.com/restic/restic/internal/backend"
)

type directStorage struct {
	backend.Backend
	mu       sync.Mutex
	uploaded int64
}

func (b *directStorage) Unwrap() backend.Backend { return b.Backend }

func (b *directStorage) Save(ctx context.Context, h backend.Handle, rd backend.RewindReader) error {
	if err := b.Backend.Save(ctx, h, rd); err != nil {
		return err
	}
	switch h.Type {
	case backend.PackFile, backend.IndexFile, backend.SnapshotFile:
		b.mu.Lock()
		b.uploaded += rd.Length()
		report(map[string]int64{"uploaded": b.uploaded})
		b.mu.Unlock()
	}
	return nil
}

func (s *staging) remember(obj stagedObject) {
	s.Objects = append(s.Objects, obj)
	if obj.Remote {
		s.Streamed += obj.Size
		s.confirmBytes(obj.Size)
		return
	}
	s.Cached += obj.Size
	report(map[string]int64{"cached": s.Cached})
	if obj.Handle.Type == backend.PackFile {
		select {
		case s.wake <- struct{}{}:
		default:
		}
	}
}

func (s *staging) confirmBytes(size int64) {
	s.Uploaded += size
	report(map[string]int64{"uploaded": s.Uploaded, "streamed": s.Streamed})
}

func (s *staging) nextPack() (stagedObject, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for s.next < len(s.Objects) {
		obj := s.Objects[s.next]
		s.next++
		if !obj.Remote && obj.Handle.Type == backend.PackFile {
			return obj, true
		}
	}
	return stagedObject{}, false
}

func (s *staging) startUploads(ctx context.Context) func() {
	ctx, stop := context.WithCancel(ctx)
	workers := min(3, transferConnections())
	s.wake = make(chan struct{}, workers)
	var group sync.WaitGroup
	for range workers {
		group.Go(func() {
			uploader := staging{dir: s.dir, Backend: s.Backend}
			for ctx.Err() == nil {
				obj, ok := s.nextPack()
				if !ok {
					select {
					case <-ctx.Done():
						return
					case <-s.wake:
						continue
					}
				}
				for delay := 5 * time.Second; ; delay = min(delay*2, time.Minute) {
					if err := uploader.send(ctx, obj); err == nil {
						s.mu.Lock()
						s.confirmBytes(obj.Size)
						s.mu.Unlock()
						break
					}
					if ctx.Err() != nil {
						return
					}
					report(map[string]bool{"uploadDelayed": true})
					select {
					case <-ctx.Done():
						return
					case <-time.After(delay):
					}
				}
			}
		})
	}
	return func() { stop(); group.Wait() }
}
