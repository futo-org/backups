package sources

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHeldRetention(t *testing.T) {
	state := filepath.Join(t.TempDir(), "sizes")
	baseline := sizes{"original", map[string]totals{"photos": {20, 200}, "music": {2, 1 << 30}}}
	if err := compareSizes(state, baseline); err != nil {
		t.Fatal(err)
	}
	for _, loss := range []sizes{
		{"original", map[string]totals{"photos": {10, 200}, "music": {80, 3 << 30}}},
		{"original", map[string]totals{"photos": {100, 3 << 30}, "music": {2, 1 << 29}}},
		{"original", map[string]totals{"photos": {20, 200}, "music": {}}},
	} {
		for range 3 {
			if err := compareSizes(state, loss); err == nil || !strings.Contains(err.Error(), state) {
				t.Fatalf("loss accepted or confirmation path missing: %v", err)
			}
		}
	}
	if err := compareSizes(state, baseline); err != nil {
		t.Fatal(err)
	}
	if err := compareSizes(state, sizes{"new exclusions", map[string]totals{"music": {}}}); err != nil {
		t.Fatal(err)
	}
}

func TestSnapshotListing(t *testing.T) {
	if filepath.Separator != '/' {
		t.Skip("Unix fixture")
	}
	counts := map[string]totals{"/music": {}, "/music2": {}}
	body := "{\"tree\":\"root\"}\n" + `{"path":"/music","type":"dir"}{"path":"/music2/a","type":"file","size":15}{"path":"/music/b","type":"file","size":3}`
	if err := countListing(strings.NewReader(body), counts); err != nil || counts["/music"] != (totals{1, 3}) || counts["/music2"] != (totals{1, 15}) {
		t.Fatal(err, counts)
	}
	for _, invalid := range []string{"", body + "{", body + `{"path":"/other","type":"file"}`} {
		if err := countListing(strings.NewReader(invalid), counts); err == nil {
			t.Fatal("accepted incomplete or mismatched listing")
		}
	}
}

func TestLiveAndMountedDataPaths(t *testing.T) {
	if filepath.Separator != '/' {
		t.Skip("macOS paths")
	}
	root := "/System/Volumes/Data/Users/test"
	for _, test := range []struct {
		aliases string
		name    string
	}{{"{}", root}, {`{"/System/Volumes/Data/Users/test":"Users/test"}`, "/Users/test"}} {
		t.Setenv("FUTO_SNAPSHOT_PATHS", test.aliases)
		counts := map[string]totals{root: {}}
		if err := countListing(strings.NewReader(`{"tree":"abc"}{"type":"file","path":"`+test.name+`/file","size":5}`), counts); err != nil || counts[root].Files != 1 {
			t.Fatal(err, counts)
		}
	}
}

func TestDataVolumeListingRoot(t *testing.T) {
	const root = "/System/Volumes/Data"
	t.Setenv("FUTO_SNAPSHOT_PATHS", `{"/System/Volumes/Data":".","/music":"music"}`)
	counts := map[string]totals{root: {}, "/music": {}}
	listing := `{"tree":"root"}{"type":"file","path":"/Users/test/file","size":7}`
	if err := countListing(strings.NewReader(listing), counts); err != nil || counts[root] != (totals{1, 7}) || counts["/music"] != (totals{}) {
		t.Fatal(err, counts)
	}
}

func TestFailedListingKeepsBaseline(t *testing.T) {
	if filepath.Separator != '/' {
		t.Skip("shell fixture")
	}
	dir := t.TempDir()
	restic := filepath.Join(dir, "restic")
	if err := os.WriteFile(restic, []byte("#!/bin/sh\necho 'repository unavailable' >&2\nexit 1\n"), 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "backup-sizes", digest([]byte("repo"))+".json")
	baseline := sizes{"original", map[string]totals{"/docs": {20, 100}, "/music": {2, 10}}}
	if err := compareSizes(path, baseline); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	err = checkRetention([]string{dir, "repo", "[]", "12345678", "", "0", "0", "/docs", "/music"}, restic)
	if err == nil || !strings.Contains(err.Error(), "repository unavailable") || !strings.Contains(err.Error(), "invalid snapshot listing") {
		t.Fatalf("missing diagnostic or listing error: %v", err)
	}
	after, err := os.ReadFile(path)
	if err != nil || string(before) != string(after) {
		t.Fatalf("baseline changed after failed listing: %v", err)
	}
}
