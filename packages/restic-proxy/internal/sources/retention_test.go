package sources

import (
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
