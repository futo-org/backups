package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/restic/restic/internal/backend"
	"github.com/restic/restic/internal/backend/local"
	"github.com/restic/restic/internal/data"
	"github.com/restic/restic/internal/repository"
	"github.com/restic/restic/internal/restic"
	"howett.net/plist"
)

const testID = "00000000-0000000000000001"
const testPayload = "ab/abababababababababababababababababababab"
const secondFile = "cd/cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd"

type testLink struct {
	input     bytes.Buffer
	sent      bytes.Buffer
	messages  [][]any
	responses []int
}

func (l *testLink) close()                      {}
func (l *testLink) Read(p []byte) (int, error)  { return l.input.Read(p) }
func (l *testLink) Write(p []byte) (int, error) { return l.sent.Write(p) }
func (l *testLink) next(_ context.Context) ([]any, error) {
	if len(l.messages) == 0 {
		return nil, disconnected
	}
	m := l.messages[0]
	l.messages = l.messages[1:]
	return m, nil
}
func (l *testLink) status(code int, _ any) error { l.responses = append(l.responses, code); return nil }
func (l *testLink) info() []byte {
	return binaryPlist(map[string]any{"Target Identifier": testID, "Unique Identifier": testID, "Device Name": "Test iPad", "Product Version": "26.6"})
}
func binaryPlist(v any) []byte {
	b, err := plist.Marshal(v, plist.BinaryFormat)
	if err != nil {
		panic(err)
	}
	return b
}
func (l *testLink) file(p string, b []byte) {
	for _, name := range []string{"source", testID + "/" + p} {
		binary.Write(&l.input, binary.BigEndian, uint32(len(name)))
		l.input.WriteString(name)
	}
	for len(b) > 0 {
		n := min(len(b), 16384)
		sendFrame(&l.input, 0x0c, b[:n])
		b = b[n:]
	}
	sendFrame(&l.input, 0, nil)
}

func fixture(revision int, payload []byte) *testLink {
	l := &testLink{messages: [][]any{{"DLMessageGetFreeDiskSpace"}}}
	if revision != 1 {
		l.messages = append(l.messages, []any{"DLMessageDownloadFiles", []any{testID + "/Status.plist", testID + "/Manifest.plist", testID + "/Manifest.db"}})
	}
	l.messages = append(l.messages, []any{"DLMessageCreateDirectory", testID + "/Snapshot"},
		[]any{"DLMessageUploadFiles", nil, nil, 0},
		[]any{"DLMessageMoveItems", map[string]any{testID + "/Snapshot/update": testID + "/" + secondFile}},
		[]any{"DLMessageRemoveItems", []any{testID + "/Snapshot"}},
		[]any{"DLMessageProcessMessage", map[string]any{"ErrorCode": uint64(0)}})
	l.file("Status.plist", binaryPlist(map[string]any{"SnapshotState": "finished", "UUID": fmt.Sprint(revision)}))
	l.file("Manifest.plist", binaryPlist(map[string]any{"IsEncrypted": true, "BackupKeyBag": []byte{1}, "ManifestKey": []byte{1}}))
	l.file("Manifest.db", []byte(fmt.Sprintf("opaque placeholder manifest %d", revision)))
	if payload != nil {
		l.file(testPayload, payload)
	}
	l.file("Snapshot/update", []byte(fmt.Sprintf("revision-%d", revision)))
	binary.Write(&l.input, binary.BigEndian, uint32(0))
	return l
}

func TestMain(m *testing.M) {
	if len(os.Args) == 4 && os.Args[1] == testID && (os.Args[2] == "usb" || os.Args[2] == "wifi") {
		openDevice = func(_ string, wifi bool, full bool) (deviceLink, error) {
			if wifi {
				interrupted := fixture(2, nil)
				interrupted.messages = interrupted.messages[:len(interrupted.messages)-1]
				return interrupted, nil
			}
			if full {
				return fixture(1, bytes.Repeat([]byte("data"), 512*1024)), nil
			}
			return fixture(2, nil), nil
		}
		main()
		return
	}
	os.Exit(m.Run())
}

func newRepo(t *testing.T) (*repository.Repository, string, string) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "repo")
	cfg := local.NewConfig()
	cfg.Path = dir
	be, err := local.Create(t.Context(), cfg, func(string, ...any) {})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { be.Close() })
	repo, err := repository.New(be, repository.Options{PackSize: repository.MinPackSize})
	if err != nil {
		t.Fatal(err)
	}
	pw := fmt.Sprintf("%x", restic.Hash([]byte(dir)))
	if err = repo.Init(t.Context(), 2, pw, nil); err != nil {
		t.Fatal(err)
	}
	return repo, dir, pw
}

func localCLI(t *testing.T, dir, pw string) func(...string) {
	return func(args ...string) {
		t.Helper()
		bin := os.Getenv("RESTIC")
		if bin == "" {
			bin = "restic"
		}
		cmd := exec.Command(bin, args...)
		cmd.Env = []string{"HOME=" + t.TempDir(), "RESTIC_REPOSITORY=" + dir, "RESTIC_PASSWORD=" + pw}
		if b, err := cmd.CombinedOutput(); err != nil {
			t.Fatal(err, string(b))
		}
	}
}

func TestTwoSnapshots(t *testing.T) {
	repo, dir, pw := newRepo(t)
	data1 := make([]byte, 20<<20)
	rand.Read(data1)
	var snapshots []result
	for i := 1; i <= 2; i++ {
		var payload []byte
		if i == 1 {
			payload = data1
		}
		link := fixture(i, payload)
		result, err := capture(t.Context(), repo, testID, false, nil, func(c *captureState) error {
			if (c.parent == nil) != (i == 1) {
				t.Fatal("wrong parent")
			}
			if err := c.serve(link); err != nil {
				return err
			}
			if i == 2 && !bytes.Contains(link.sent.Bytes(), []byte("opaque placeholder manifest")) {
				t.Fatal("missing prior manifest")
			}
			if i == 1 {
				deadline := time.Now().Add(5 * time.Second)
				for {
					packs, _ := filepath.Glob(filepath.Join(dir, "data", "*", "*"))
					if len(packs) > 0 {
						break
					}
					if time.Now().After(deadline) {
						t.Fatal("upload did not start during capture")
					}
					time.Sleep(10 * time.Millisecond)
				}
				published, _ := os.ReadDir(filepath.Join(dir, "snapshots"))
				if len(published) != 0 {
					t.Fatal("premature snapshot")
				}
			}
			entries, _ := os.ReadDir(c.cache)
			var staged int64
			for _, e := range entries {
				info, _ := e.Info()
				staged += info.Size()
			}
			t.Log("Metadata bytes on disk", staged)
			if staged > 4096 || c.files[c.root+"/"+testPayload].local != "" {
				t.Fatal("payload was staged locally")
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("Version %d, %d bytes processed, %d added", i, result.Bytes, result.Added)
		snapshots = append(snapshots, result)
	}
	if snapshots[0].Added < 20<<20 || snapshots[1].Added > 64<<10 {
		t.Fatal("expected deduplication")
	}
	run := localCLI(t, dir, pw)
	run("check", "--read-data")
	for i, s := range snapshots {
		out := t.TempDir()
		run("restore", s.Snapshot, "--target", out)
		root := filepath.Join(out, "ready/MobileSync/Backup", testID)
		got, err := os.ReadFile(filepath.Join(root, testPayload))
		if err != nil || !bytes.Equal(got, data1) {
			t.Fatal("restored payload differed", err)
		}
		b, err := os.ReadFile(filepath.Join(root, secondFile))
		if err != nil || string(b) != fmt.Sprintf("revision-%d", i+1) {
			t.Fatal("restored wrong revision")
		}
	}
}

func TestFailureDoesNotPublish(t *testing.T) {
	for _, kind := range []string{"truncated", "disconnected", "device-error", "wrong-device", "unencrypted", "unfinished", "no-data", "cancelled", "bad-manifest", "clear-db"} {
		t.Run(kind, func(t *testing.T) {
			repo, _, _ := newRepo(t)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			_, err := capture(ctx, repo, testID, true, nil, func(c *captureState) error {
				l := fixture(1, []byte("original"))
				switch kind {
				case "truncated":
					l.input.Truncate(l.input.Len() - 10)
				case "disconnected":
					l.messages = l.messages[:len(l.messages)-1]
				case "device-error":
					l.messages[len(l.messages)-1][1] = map[string]any{"ErrorCode": uint64(1)}
				}
				if err := c.serve(l); err != nil {
					return err
				}
				switch kind {
				case "wrong-device":
					return c.put(c.root+"/Info.plist", bytes.NewReader(binaryPlist(map[string]string{"Target Identifier": "other"})))
				case "unencrypted":
					return c.put(c.root+"/Manifest.plist", bytes.NewReader(binaryPlist(map[string]any{"IsEncrypted": false})))
				case "unfinished":
					return c.put(c.root+"/Status.plist", bytes.NewReader(binaryPlist(map[string]string{"SnapshotState": "running"})))
				case "cancelled":
					cancel()
				case "bad-manifest":
					c.remove(c.root + "/Manifest.db")
				case "clear-db":
					return c.put(c.root+"/Manifest.db", strings.NewReader("SQLite format 3\x00"))
				case "no-data":
					c.remove(c.root + "/ab")
					c.remove(c.root + "/cd")
				}
				return nil
			})
			if err == nil {
				t.Fatal("capture should fail")
			}
			count := 0
			if err := data.ForAllSnapshots(t.Context(), repo, repo, nil, func(restic.ID, *data.Snapshot, error) error { count++; return nil }); err != nil || count != 0 {
				t.Fatal("unverified snapshot published", err)
			}
			if err := repo.LoadIndex(t.Context(), nil); err != nil {
				t.Fatal(err)
			}
		})
	}
}
func TestReadBackAndMutations(t *testing.T) {
	repo, _, _ := newRepo(t)
	_, err := capture(t.Context(), repo, testID, true, nil, func(c *captureState) error {
		if err := c.serve(fixture(1, []byte("original"))); err != nil {
			return err
		}
		for _, bad := range []string{"..", testID + "/../x", testID + "/x/../../y", testID + "x/foo", "/tmp/file", testID + "/./bad", testID + "/bad\\name", testID + "/a\x00b"} {
			if _, err := c.clean(bad); !errors.Is(err, invalid) {
				t.Fatal("unsafe request accepted")
			}
		}
		if err := c.move(c.root+"/ab", c.root+"/copied", true); err != nil {
			return err
		}
		var output bytes.Buffer
		copied := testID + "/copied/" + filepath.Base(testPayload)
		missing, err := c.send(&output, []any{copied})
		if err != nil || len(missing) != 0 || !bytes.Contains(output.Bytes(), []byte("original")) {
			t.Fatal("copied payload", missing, err)
		}
		output.Reset()
		missing, err = c.send(&output, []any{testID + "/" + testPayload, testID + "/none"})
		if err != nil || len(missing) != 1 || !bytes.Contains(output.Bytes(), []byte("original")) {
			t.Fatal("readback", err)
		}
		c.remove(c.root + "/copied")
		return c.put(c.root+"/"+secondFile, io.LimitReader(rand.Reader, 128))
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestWireTypes(t *testing.T) {
	var message []any
	if _, err := plist.Unmarshal(binaryPlist([]any{"DLMessageProcessMessage", map[string]any{"ErrorCode": uint64(0)}}), &message); err != nil {
		t.Fatal(err)
	}
	if m, ok := message[1].(map[string]any); !ok || m["ErrorCode"] != uint64(0) {
		t.Fatalf("%#v", message)
	}
}

type failedUpload struct{ backend.Backend }

func (b failedUpload) Save(ctx context.Context, h backend.Handle, r backend.RewindReader) error {
	if h.Type == backend.PackFile {
		return errors.New("storage unavailable")
	}
	return b.Backend.Save(ctx, h, r)
}

func reopen(t *testing.T, dir, pw string, fail bool) *repository.Repository {
	t.Helper()
	ctx := t.Context()
	cfg := local.NewConfig()
	cfg.Path = dir
	src, err := local.Open(ctx, cfg, func(string, ...any) {})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { src.Close() })
	var be backend.Backend = src
	if fail {
		be = failedUpload{src}
	}
	repo, err := repository.New(be, repository.Options{PackSize: repository.MinPackSize})
	if err != nil {
		t.Fatal(err)
	}
	if err = repo.SearchKey(ctx, pw, 20, ""); err != nil {
		t.Fatal(err)
	}
	if err = repo.LoadIndex(ctx, nil); err != nil {
		t.Fatal(err)
	}
	return repo
}

func TestRetryAfterFailedUpload(t *testing.T) {
	initial, dir, pw := newRepo(t)
	ctx := t.Context()
	first, err := capture(ctx, initial, testID, false, nil, func(c *captureState) error {
		return c.serve(fixture(1, []byte("original")))
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, failure := range []string{"old-status", "storage", "retry"} {
		repo := reopen(t, dir, pw, failure == "storage")
		_, err = capture(ctx, repo, testID, false, nil, func(c *captureState) error {
			if c.parent == nil || c.parent.String() != first.Snapshot {
				t.Fatal("invalid parent after failure")
			}
			if failure == "old-status" {
				return c.serve(fixture(1, nil))
			}
			return c.serve(fixture(2, nil))
		})
		if (err == nil) != (failure == "retry") {
			t.Fatal(failure, err)
		}
	}
	count := 0
	if err = data.ForAllSnapshots(ctx, initial, initial, nil, func(restic.ID, *data.Snapshot, error) error { count++; return nil }); err != nil || count != 2 {
		t.Fatal("wrong snapshot count", count, err)
	}
}

func TestPruneMiddleDeviceSnapshot(t *testing.T) {
	repo, dir, pw := newRepo(t)
	run := localCLI(t, dir, pw)
	pathB := "ef/" + strings.Repeat("ef", 20)
	onlyInB := "12/" + strings.Repeat("12", 20)
	bodyB := make([]byte, 2<<20)
	rand.Read(bodyB)
	var parent string
	save := func(rev int) string {
		t.Helper()
		res, err := capture(t.Context(), repo, testID, false, nil, func(c *captureState) error {
			if (parent == "" && c.parent != nil) || (parent != "" && (c.parent == nil || c.parent.String() != parent)) {
				t.Fatal("wrong previous snapshot", rev)
			}
			link := fixture(rev, nil)
			switch rev {
			case 1:
				link = fixture(1, []byte("from A"))
			case 2:
				link.input.Truncate(link.input.Len() - 4)
				link.file(pathB, bodyB)
				link.file(onlyInB, []byte("removed in C"))
				binary.Write(&link.input, binary.BigEndian, uint32(0))
			case 3:
				link.messages = append([][]any{{"DLMessageRemoveItems", []any{testID + "/" + onlyInB}}}, link.messages...)
			}
			if err := c.serve(link); err != nil {
				return err
			}
			if rev > 1 && !bytes.Contains(link.sent.Bytes(), []byte(fmt.Sprintf("opaque placeholder manifest %d", rev-1))) {
				t.Fatal("missing prior Apple manifest", rev)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		parent = res.Snapshot
		return res.Snapshot
	}
	restore := func(id string) map[string]string {
		t.Helper()
		out := t.TempDir()
		run("restore", id, "--target", out)
		root := filepath.Join(out, "ready")
		files := make(map[string]string)
		err := fs.WalkDir(os.DirFS(root), ".", func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() {
				files[p] = "directory"
				return nil
			}
			buf, err := os.ReadFile(filepath.Join(root, p))
			if err != nil {
				return err
			}
			files[p] = restic.Hash(buf).String()
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		return files
	}
	a, b, c := save(1), save(2), save(3)
	before := restore(c)
	run("forget", b, "--prune")
	run("check", "--read-data")
	if after := restore(c); !maps.Equal(before, after) {
		t.Fatal("C changed after pruning B")
	}
	root := base + testID + "/"
	if before[root+pathB] != restic.Hash(bodyB).String() || before[root+testPayload] != restic.Hash([]byte("from A")).String() || before[root+onlyInB] != "" || before[root+"Manifest.db"] != restic.Hash([]byte("opaque placeholder manifest 3")).String() {
		t.Fatal("C is incomplete")
	}
	if restore(a)[root+pathB] != "" {
		t.Fatal("A should not contain B's file")
	}
	repo = reopen(t, dir, pw, false)
	d := save(4)
	if restore(d)[root+pathB] != before[root+pathB] {
		t.Fatal("D did not retain B's file")
	}
	run("check", "--read-data")
}

func TestEmptyFileDataFrame(t *testing.T) {
	for _, end := range []byte{0, 0x0b} {
		for _, parts := range [][]string{{""}, {"one", "", "two"}} {
			var frames bytes.Buffer
			for _, part := range parts {
				if err := sendFrame(&frames, 0x0c, []byte(part)); err != nil {
					t.Fatal(err)
				}
			}
			if err := sendFrame(&frames, end, nil); err != nil {
				t.Fatal(err)
			}
			reader := &fileReader{stream: &frames, session: &captureState{ctx: t.Context()}}
			got, err := io.ReadAll(reader)
			if err != nil || string(got) != strings.Join(parts, "") || !reader.done || frames.Len() != 0 {
				t.Fatalf("%q: %q, %v", parts, got, err)
			}
		}
	}
}
