package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"regexp"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/restic/chunker"
	"github.com/restic/restic/internal/data"
	"github.com/restic/restic/internal/repository"
	"github.com/restic/restic/internal/restic"
	"howett.net/plist"
)

const base = "MobileSync/Backup/"
const digestFile = "futo-iphone.digests"
const recordFile = "futo-iphone.json"
const format = "futo-iphone-v2"

var shard = regexp.MustCompile("^[a-fA-F0-9]{2}/[a-fA-F0-9]{40}$")
var metadata = regexp.MustCompile("^(Info\\.plist|Status\\.plist|Manifest\\.plist|Manifest\\.db)([.-].*)?$")

type entry struct {
	dir      bool
	ids      restic.IDs
	sum      [32]byte
	size     uint64
	local    string
	modified time.Time
}

type record struct {
	Format string `json:"format"`
	Files  int    `json:"files"`
	Bytes  uint64 `json:"bytes"`
	SHA    string `json:"sha256"`
}

type batch struct {
	saver  restic.BlobSaver
	ctx    context.Context
	stop   chan error
	result chan error
}

type captureState struct {
	ctx            context.Context
	repo           *repository.Repository
	root           string
	id             string
	parent         *restic.ID
	files          map[string]*entry
	cache          string
	staging        *staging
	writer         *batch
	chunker        *chunker.Chunker
	buffer         []byte
	stats          data.SnapshotSummary
	statusBefore   [32]byte
	received       uint64
	lastReport     time.Time
	checkpoint     uint64
	checkpointSize uint64
}

type result struct {
	Snapshot string `json:"snapshot"`
	Added    uint64 `json:"added"`
	Bytes    uint64 `json:"bytes"`
}

func capture(ctx context.Context, repo *repository.Repository, id string, full bool, staged *staging, transfer func(*captureState) error) (out result, err error) {
	if !validDevice.MatchString(id) {
		return result{}, invalid
	}
	var parentDir string
	if staged != nil {
		parentDir = staged.dir
	}
	cache, err := os.MkdirTemp(parentDir, "futo-device-")
	if err != nil {
		return result{}, err
	}
	defer func() {
		if os.RemoveAll(cache) == nil && staged != nil {
			staged.mu.Lock()
			staged.metadataBytes = 0
			staged.mu.Unlock()
		}
	}()
	c := &captureState{ctx: ctx, repo: repo, root: base + id, id: id, cache: cache, staging: staged, checkpointSize: 256 << 20, files: map[string]*entry{}, buffer: make([]byte, chunker.MaxSize), stats: data.SnapshotSummary{BackupStart: time.Now()}}
	defer func() {
		if uploadErr := c.flush(incomplete); uploadErr != nil && !errors.Is(uploadErr, incomplete) && ctx.Err() == nil {
			err = uploadErr
		}
	}()
	if !full {
		if err := c.loadParent(); err != nil {
			return result{}, err
		}
	}
	if err := c.mkdir(c.root); err != nil {
		return result{}, err
	}
	if err := transfer(c); err != nil {
		return result{}, err
	}
	if err := ctx.Err(); err != nil {
		return result{}, err
	}
	host, err := c.validate()
	if err != nil {
		return result{}, err
	}
	rec, sums, err := c.inventory(nil)
	if err != nil {
		return result{}, err
	}
	for _, f := range c.files {
		if f.local != "" {
			file, err := os.Open(f.local)
			if err != nil {
				return result{}, err
			}
			stored, err := c.stream(file)
			file.Close()
			if err != nil {
				return result{}, err
			}
			if stored.sum != f.sum || stored.size != f.size {
				return result{}, invalid
			}
			f.ids = stored.ids
		}
	}
	raw, err := json.Marshal(rec)
	if err != nil {
		return result{}, err
	}
	for name, b := range map[string][]byte{recordFile: raw, digestFile: sums} {
		if c.files[name], err = c.stream(bytes.NewReader(b)); err != nil {
			return result{}, err
		}
	}
	tree, err := c.saveTree()
	if err != nil {
		return result{}, err
	}
	if err := c.flush(nil); err != nil {
		return result{}, err
	}
	if err := ctx.Err(); err != nil {
		return result{}, err
	}
	now := time.Now()
	snapshot, err := data.NewSnapshot([]string{"/ready"}, []string{"futo-iphone-v2", deviceTag(id)}, host, now)
	if err != nil {
		return result{}, err
	}
	c.stats.BackupEnd = now
	snapshot.Tree = &tree
	snapshot.Summary = &c.stats
	snapshot.Parent = c.parent
	snapshot.ProgramVersion = "FUTO Devices"
	sid, err := data.SaveSnapshot(ctx, repo, snapshot)
	if err != nil {
		return result{}, err
	}
	return result{sid.String(), c.stats.DataAdded, c.stats.TotalBytesProcessed}, nil
}

func (c *captureState) begin() error {
	if err := c.ctx.Err(); err != nil {
		return err
	}
	if c.writer != nil {
		return c.writer.ctx.Err()
	}
	b := &batch{stop: make(chan error, 1), result: make(chan error, 1)}
	started := make(chan struct{})
	go func() {
		b.result <- c.repo.WithBlobUploader(c.ctx, func(ctx context.Context, u restic.BlobSaverWithAsync) error {
			b.ctx, b.saver = ctx, u
			close(started)
			return <-b.stop
		})
	}()
	select {
	case <-started:
		c.writer = b
		return nil
	case err := <-b.result:
		return err
	}
}

func (c *captureState) flush(abort error) error {
	if c.writer == nil {
		return nil
	}
	b := c.writer
	c.writer = nil
	b.stop <- abort
	return <-b.result
}

func (c *captureState) SaveBlob(_ context.Context, t restic.BlobType, buf []byte, id restic.ID, _ bool) (restic.ID, bool, int, error) {
	if err := c.begin(); err != nil {
		return restic.ID{}, false, 0, err
	}
	key, known, packed, err := c.writer.saver.SaveBlob(c.writer.ctx, t, buf, id, false)
	if err == nil && !known {
		c.stats.DataAdded += uint64(len(buf))
		c.stats.DataAddedPacked += uint64(packed)
		if t == restic.TreeBlob {
			c.stats.TreeBlobs++
		} else {
			c.stats.DataBlobs++
		}
	}
	return key, known, packed, err
}

func (c *captureState) stream(r io.Reader) (*entry, error) {
	pol := c.repo.Config().ChunkerPolynomial
	if c.chunker == nil {
		c.chunker = chunker.New(r, pol)
	} else {
		c.chunker.Reset(r, pol)
	}
	h := sha256.New()
	f := &entry{modified: time.Now(), ids: restic.IDs{}}
	for {
		if err := c.ctx.Err(); err != nil {
			return nil, err
		}
		chunk, err := c.chunker.Next(c.buffer)
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		id, _, _, err := c.SaveBlob(c.ctx, restic.DataBlob, chunk.Data, restic.ID{}, false)
		if err != nil {
			return nil, err
		}
		if c.stats.DataAdded-c.checkpoint >= c.checkpointSize {
			if err := c.flush(nil); err != nil {
				return nil, err
			}
			c.checkpoint = c.stats.DataAdded
		}
		h.Write(chunk.Data)
		f.ids = append(f.ids, id)
		f.size += uint64(len(chunk.Data))
	}
	copy(f.sum[:], h.Sum(nil))
	return f, nil
}

func (c *captureState) writeTo(f *entry, w io.Writer) error {
	if f == nil || f.dir {
		return invalid
	}
	if f.local != "" {
		fp, err := os.Open(f.local)
		if err != nil {
			return err
		}
		defer fp.Close()
		n, err := io.Copy(w, fp)
		if err != nil {
			return err
		}
		if uint64(n) != f.size {
			return invalid
		}
		return nil
	}
	var size uint64
	for _, id := range f.ids {
		if len(c.repo.LookupBlob(restic.DataBlob, id)) == 0 {
			if err := c.flush(nil); err != nil {
				return err
			}
		}
		chunk, err := c.repo.LoadBlob(c.ctx, restic.DataBlob, id, c.buffer[:0])
		if err != nil {
			return err
		}
		if n, err := w.Write(chunk); err != nil {
			return err
		} else if n != len(chunk) {
			return io.ErrShortWrite
		}
		size += uint64(len(chunk))
	}
	if size != f.size {
		return invalid
	}
	return nil
}

func (c *captureState) read(f *entry, limit uint64) ([]byte, error) {
	if f == nil || f.size > limit {
		return nil, invalid
	}
	var b bytes.Buffer
	err := c.writeTo(f, &b)
	return b.Bytes(), err
}

func (c *captureState) clean(p string) (string, error) {
	p = strings.TrimSuffix(p, "/")
	if !safe(p) || (p != c.id && !strings.HasPrefix(p, c.id+"/")) {
		return "", invalid
	}
	return base + p, nil
}

func safe(p string) bool {
	return p != "" && len(p) <= 4096 && !strings.HasPrefix(p, "/") && !strings.ContainsAny(p, "\x00\\") && path.Clean(p) == p && p != "." && p != ".." && !strings.HasPrefix(p, "../") && strings.Count(p, "/") < 32
}

func (c *captureState) mkdir(p string) error {
	for p != "." {
		if f := c.files[p]; f != nil {
			if !f.dir {
				return invalid
			}
			return nil
		}
		c.files[p] = &entry{dir: true, modified: time.Now()}
		p = path.Dir(p)
	}
	return nil
}

type metadataWriter struct {
	file    *os.File
	staging *staging
	size    int64
}

func (w *metadataWriter) Write(data []byte) (int, error) {
	if s := w.staging; s != nil {
		s.mu.Lock()
		defer s.mu.Unlock()
		if !s.room(int64(len(data))) {
			return 0, syscall.ENOSPC
		}
	}
	n, err := w.file.Write(data)
	w.size += int64(n)
	if w.staging != nil {
		w.staging.metadataBytes += int64(n)
	}
	return n, err
}

func (c *captureState) releaseMetadata(file string, size int64) {
	if os.Remove(file) == nil && c.staging != nil {
		c.staging.mu.Lock()
		c.staging.metadataBytes -= size
		c.staging.mu.Unlock()
	}
}

func (c *captureState) stageMetadata(write func(io.Writer) error) (*entry, error) {
	fp, err := os.CreateTemp(c.cache, "meta-")
	if err != nil {
		return nil, err
	}
	w := &metadataWriter{file: fp, staging: c.staging}
	sum := sha256.New()
	err = write(io.MultiWriter(w, sum))
	if closeErr := fp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		c.releaseMetadata(fp.Name(), w.size)
		return nil, err
	}
	f := &entry{size: uint64(w.size), local: fp.Name(), modified: time.Now()}
	copy(f.sum[:], sum.Sum(nil))
	return f, nil
}

func (c *captureState) replace(p string, next *entry) {
	prior := c.files[p]
	if next == nil {
		delete(c.files, p)
	} else {
		c.files[p] = next
	}
	if prior == nil || prior.local == "" {
		return
	}
	for _, f := range c.files {
		if f.local == prior.local {
			return
		}
	}
	c.releaseMetadata(prior.local, int64(prior.size))
}

func (c *captureState) put(p string, r io.Reader) error {
	if !strings.HasPrefix(p, c.root+"/") || !safe(p) {
		return invalid
	}
	if err := c.mkdir(path.Dir(p)); err != nil {
		return err
	}
	if f := c.files[p]; f != nil && f.dir {
		return invalid
	}
	var f *entry
	var err error
	if metadata.MatchString(path.Base(p)) {
		f, err = c.stageMetadata(func(dst io.Writer) error {
			_, err := io.Copy(dst, r)
			return err
		})
	} else {
		f, err = c.stream(r)
	}
	if err == nil {
		c.replace(p, f)
	}
	return err
}

func (c *captureState) remove(p string) {
	if f := c.files[p]; f != nil && f.dir {
		for k := range c.files {
			if strings.HasPrefix(k, p+"/") {
				c.replace(k, nil)
			}
		}
	}
	c.replace(p, nil)
}

func (c *captureState) move(from, to string, copyOnly bool) error {
	f := c.files[from]
	if f == nil || from == c.root || to == c.root || strings.HasPrefix(to, from+"/") || strings.HasPrefix(from, to+"/") {
		return invalid
	}
	if from == to {
		return nil
	}
	if err := c.mkdir(path.Dir(to)); err != nil {
		return err
	}
	c.remove(to)
	moves := map[string]*entry{to: f}
	if f.dir {
		for k, e := range c.files {
			if strings.HasPrefix(k, from+"/") {
				moves[to+k[len(from):]] = e
			}
		}
	}
	for k, e := range moves {
		c.files[k] = e
	}
	if !copyOnly {
		c.remove(from)
	}
	return nil
}

func (c *captureState) children() map[string][]string {
	out := map[string][]string{}
	for p := range c.files {
		out[path.Dir(p)] = append(out[path.Dir(p)], p)
	}
	for _, paths := range out {
		sort.Strings(paths)
	}
	return out
}

func (c *captureState) inventory(previous []byte) (record, []byte, error) {
	children := c.children()
	h := sha256.New()
	rec := record{Format: format}
	var sums bytes.Buffer
	var walk func(string) error
	walk = func(dir string) error {
		for _, p := range children[dir] {
			if p == recordFile || p == digestFile {
				continue
			}
			f := c.files[p]
			if f.dir {
				fmt.Fprintf(h, "D%s\x00", p)
				if err := walk(p); err != nil {
					return err
				}
			} else {
				if previous != nil {
					if len(previous) < 32 {
						return invalid
					}
					copy(f.sum[:], previous[:32])
					previous = previous[32:]
				}
				fmt.Fprintf(h, "F%s\x00", p)
				binary.Write(h, binary.BigEndian, f.size)
				h.Write(f.sum[:])
				sums.Write(f.sum[:])
				rec.Files++
				rec.Bytes += f.size
			}
		}
		return nil
	}
	if err := walk("."); err != nil || len(previous) > 0 {
		return record{}, nil, invalid
	}
	rec.SHA = fmt.Sprintf("%x", h.Sum(nil))
	return rec, sums.Bytes(), nil
}

func (c *captureState) saveTree() (restic.ID, error) {
	children := c.children()
	var write func(string) (restic.ID, error)
	write = func(dir string) (restic.ID, error) {
		w := data.NewTreeWriter(c)
		for _, p := range children[dir] {
			f := c.files[p]
			n := &data.Node{Name: path.Base(p), Mode: 0600, Type: data.NodeTypeFile, ModTime: f.modified, AccessTime: f.modified, ChangeTime: f.modified, Links: 1, Content: f.ids, Size: f.size}
			if f.dir {
				sub, err := write(p)
				if err != nil {
					return restic.ID{}, err
				}
				n.Type = data.NodeTypeDir
				n.Mode = os.ModeDir | 0700
				n.Subtree = &sub
			} else {
				c.stats.TotalFilesProcessed++
				c.stats.TotalBytesProcessed += f.size
			}
			if err := w.AddNode(n); err != nil {
				return restic.ID{}, err
			}
		}
		return w.Finalize(c.ctx)
	}
	ready, err := write(".")
	if err != nil {
		return restic.ID{}, err
	}
	w := data.NewTreeWriter(c)
	now := time.Now()
	if err := w.AddNode(&data.Node{Name: "ready", Mode: os.ModeDir | 0700, Type: data.NodeTypeDir, Subtree: &ready, ModTime: now, AccessTime: now, ChangeTime: now}); err != nil {
		return restic.ID{}, err
	}
	return w.Finalize(c.ctx)
}

func (c *captureState) loadParent() error {
	var latest *data.Snapshot
	err := data.ForAllSnapshots(c.ctx, c.repo, c.repo, nil, func(_ restic.ID, s *data.Snapshot, err error) error {
		if err != nil {
			return err
		}
		if s.HasTags([]string{deviceTag(c.id), format}) && (latest == nil || latest.Time.Before(s.Time)) {
			latest = s
		}
		return nil
	})
	if err != nil || latest == nil {
		return err
	}
	if latest.Tree == nil {
		return invalid
	}
	c.parent = latest.ID()
	var load func(string, restic.ID) error
	load = func(dir string, tree restic.ID) error {
		nodes, err := data.LoadTree(c.ctx, c.repo, tree)
		if err != nil {
			return err
		}
		for item := range nodes {
			if item.Error != nil {
				return item.Error
			}
			n := item.Node
			if !safe(n.Name) || strings.Contains(n.Name, "/") {
				return invalid
			}
			p := path.Join(dir, n.Name)
			if !safe(p) || c.files[p] != nil {
				return invalid
			}
			if dir == "" {
				if n.Name != "ready" || n.Subtree == nil {
					return invalid
				}
				if err := load(".", *n.Subtree); err != nil {
					return err
				}
				continue
			}
			if p != "MobileSync" && p != "MobileSync/Backup" && p != c.root && !strings.HasPrefix(p, c.root+"/") && p != digestFile && p != recordFile {
				return invalid
			}
			f := &entry{size: n.Size, ids: n.Content, modified: n.ModTime}
			c.files[p] = f
			if n.Type == data.NodeTypeDir && n.Subtree != nil {
				f.dir = true
				if err := load(p, *n.Subtree); err != nil {
					return err
				}
			} else if n.Type != data.NodeTypeFile {
				return invalid
			}
		}
		return nil
	}
	if err := load("", *latest.Tree); err != nil {
		return err
	}
	raw, err := c.read(c.files[recordFile], 4096)
	if err != nil {
		return err
	}
	sums, err := c.read(c.files[digestFile], uint64(len(c.files))*32)
	if err != nil {
		return err
	}
	delete(c.files, recordFile)
	delete(c.files, digestFile)
	var expected record
	actual, _, err := c.inventory(sums)
	if err != nil || json.Unmarshal(raw, &expected) != nil || expected != actual {
		return invalid
	}
	for p, f := range c.files {
		if f.dir || !metadata.MatchString(path.Base(p)) {
			continue
		}
		staged, err := c.stageMetadata(func(dst io.Writer) error { return c.writeTo(f, dst) })
		if err != nil {
			return err
		}
		if staged.sum != f.sum {
			c.releaseMetadata(staged.local, int64(staged.size))
			return invalid
		}
		f.local = staged.local
	}
	if _, err := c.validate(); err != nil {
		return err
	}
	c.statusBefore = c.files[c.root+"/Status.plist"].sum
	return nil
}

func (c *captureState) validate() (string, error) {
	get := func(name string, v any) error {
		raw, err := c.read(c.files[c.root+"/"+name+".plist"], 128<<20)
		if err != nil {
			return err
		}
		if _, err := plist.Unmarshal(raw, v); err != nil {
			return invalid
		}
		return nil
	}
	var info struct {
		Target string `plist:"Target Identifier"`
		Unique string `plist:"Unique Identifier"`
		Name   string `plist:"Device Name"`
	}
	var status struct{ SnapshotState string }
	var manifest struct {
		IsEncrypted               bool
		BackupKeyBag, ManifestKey []byte
	}
	if err := get("Info", &info); err != nil || !strings.EqualFold(info.Target, c.id) || !strings.EqualFold(info.Unique, c.id) {
		return "", invalid
	}
	if err := get("Status", &status); err != nil || status.SnapshotState != "finished" || c.files[c.root+"/Status.plist"].sum == c.statusBefore {
		return "", incomplete
	}
	if err := get("Manifest", &manifest); err != nil || !manifest.IsEncrypted || len(manifest.BackupKeyBag) == 0 || len(manifest.ManifestKey) == 0 {
		return "", unencrypted
	}
	db := c.files[c.root+"/Manifest.db"]
	if db == nil || db.local == "" || db.size == 0 {
		return "", invalid
	}
	fp, err := os.Open(db.local)
	if err != nil {
		return "", err
	}
	defer fp.Close()
	var buf [16]byte
	if _, err = io.ReadFull(fp, buf[:]); err != nil && !errors.Is(err, io.ErrUnexpectedEOF) {
		return "", err
	}
	if string(buf[:]) == "SQLite format 3\x00" {
		return "", unencrypted
	}
	for p, f := range c.files {
		tail := strings.TrimPrefix(p, c.root+"/")
		if !f.dir && f.size > 0 && shard.MatchString(tail) && strings.EqualFold(tail[:2], tail[3:5]) {
			name := strings.Map(func(r rune) rune {
				if r < 32 {
					return -1
				}
				return r
			}, info.Name)
			if name == "" {
				name = "Apple device"
			}
			return "iOS • " + name + " · " + c.id[len(c.id)-4:], nil
		}
	}
	return "", invalid
}
