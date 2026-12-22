package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"sync"

	"github.com/restic/restic/internal/backend"
	"github.com/restic/restic/internal/data"
	"github.com/restic/restic/internal/repository"
	"github.com/restic/restic/internal/restic"
	"golang.org/x/sync/errgroup"
)

func (s *staging) send(ctx context.Context, obj stagedObject) error {
	if obj.Remote {
		return incomplete
	}
	f, err := os.Open(s.path(obj.Handle))
	if err != nil {
		return err
	}
	defer f.Close()
	hash := sha256.New()
	n, err := io.Copy(hash, f)
	if err != nil {
		return err
	}
	if n != obj.Size || hex.EncodeToString(hash.Sum(nil)) != obj.Handle.Name {
		return invalid
	}
	rd, err := backend.NewFileReader(f, nil)
	if err != nil {
		return err
	}
	return s.Backend.Save(ctx, obj.Handle, rd)
}

func (s *staging) confirm(ctx context.Context, snapshot stagedObject) error {
	return s.Backend.Load(ctx, snapshot.Handle, 0, 0, func(rd io.Reader) error {
		h := sha256.New()
		n, err := io.Copy(h, rd)
		if err != nil {
			return err
		}
		if n != snapshot.Size || hex.EncodeToString(h.Sum(nil)) != snapshot.Handle.Name {
			return invalid
		}
		return nil
	})
}

func (s *staging) upload(ctx context.Context, repo *repository.Repository, id string) (result, error) {
	raw, err := os.ReadFile(filepath.Join(s.dir, "ready.json"))
	if err != nil {
		return result{}, err
	}
	var m manifest
	if json.Unmarshal(raw, &m) != nil || m.Device != deviceTag(id) || m.Repository != repo.Config().ID || m.Bytes == 0 {
		return result{}, invalid
	}
	var snapshot stagedObject
	var packs, indexes []stagedObject
	for _, obj := range m.Objects {
		if _, err := restic.ParseID(obj.Handle.Name); err != nil || obj.Size <= 0 {
			return result{}, invalid
		}
		switch obj.Handle.Type {
		case backend.PackFile:
			packs = append(packs, obj)
		case backend.IndexFile:
			indexes = append(indexes, obj)
		case backend.SnapshotFile:
			if snapshot.Size != 0 || obj.Handle.Name != m.Snapshot || obj.Remote {
				return result{}, invalid
			}
			snapshot = obj
		default:
			return result{}, invalid
		}
	}
	if snapshot.Size == 0 {
		return result{}, invalid
	}
	if info, err := s.Backend.Stat(ctx, snapshot.Handle); err == nil {
		if info.Size != snapshot.Size {
			return result{}, invalid
		}
		return m.result, s.confirm(ctx, snapshot)
	} else if !s.Backend.IsNotExist(err) {
		return result{}, err
	}

	available := map[string]int64{}
	if err := s.Backend.List(ctx, backend.PackFile, func(f backend.FileInfo) error { available[f.Name] = f.Size; return nil }); err != nil {
		return result{}, err
	}
	var uploaded, streamed int64
	var missing []stagedObject
	for _, obj := range packs {
		if obj.Remote {
			streamed += obj.Size
		}
		if available[obj.Handle.Name] == obj.Size {
			uploaded += obj.Size
		} else if obj.Remote {
			return result{}, incomplete
		} else {
			missing = append(missing, obj)
		}
	}
	var mu sync.Mutex
	advance := func(size int64) {
		mu.Lock()
		defer mu.Unlock()
		uploaded += size
		report(map[string]int64{"uploaded": uploaded, "cached": m.Cached, "streamed": streamed})
	}
	advance(0)
	group, transfer := errgroup.WithContext(ctx)
	group.SetLimit(min(4, transferConnections()))
	for _, obj := range missing {
		if transfer.Err() != nil {
			break
		}
		group.Go(func() error {
			if err := s.send(transfer, obj); err != nil {
				return err
			}
			advance(obj.Size)
			return nil
		})
	}
	if err := group.Wait(); err != nil {
		return result{}, err
	}
	if err := ctx.Err(); err != nil {
		return result{}, err
	}
	for _, obj := range packs {
		available[obj.Handle.Name] = obj.Size
	}
	for _, obj := range indexes {
		if info, err := s.Backend.Stat(ctx, obj.Handle); err == nil && info.Size == obj.Size {
			advance(obj.Size)
			continue
		} else if err != nil && !s.Backend.IsNotExist(err) {
			return result{}, err
		}
		if err := s.send(ctx, obj); err != nil {
			return result{}, err
		}
		advance(obj.Size)
	}
	if err := repo.LoadIndex(ctx, nil); err != nil {
		return result{}, err
	}
	sid, err := restic.ParseID(m.Snapshot)
	if err != nil {
		return result{}, invalid
	}
	sn, err := data.LoadSnapshot(ctx, repo, sid)
	if err != nil {
		return result{}, err
	}
	if sn.Tree == nil || !sn.HasTags([]string{m.Device, format}) {
		return result{}, invalid
	}
	if err := checkReferences(ctx, repo, *sn.Tree, available); err != nil {
		return result{}, err
	}
	if err := s.send(ctx, snapshot); err != nil {
		return result{}, err
	}
	if err := s.confirm(ctx, snapshot); err != nil {
		return result{}, err
	}
	advance(snapshot.Size)
	return m.result, nil
}

func checkReferences(ctx context.Context, repo *repository.Repository, root restic.ID, packs map[string]int64) error {
	present := func(t restic.BlobType, id restic.ID) bool {
		for _, blob := range repo.LookupBlob(t, id) {
			if packs[blob.PackID.String()] >= int64(blob.Offset)+int64(blob.Length) {
				return true
			}
		}
		return false
	}
	seen := map[restic.ID]bool{}
	trees := []restic.ID{root}
	for len(trees) > 0 {
		tree := trees[len(trees)-1]
		trees = trees[:len(trees)-1]
		if seen[tree] {
			continue
		}
		seen[tree] = true
		if !present(restic.TreeBlob, tree) {
			return incomplete
		}
		nodes, err := data.LoadTree(ctx, repo, tree)
		if err != nil {
			return err
		}
		for item := range nodes {
			if item.Error != nil {
				return item.Error
			}
			if item.Node.Subtree != nil {
				trees = append(trees, *item.Node.Subtree)
			}
			for _, id := range item.Node.Content {
				if !present(restic.DataBlob, id) {
					return incomplete
				}
			}
		}
	}
	return nil
}
