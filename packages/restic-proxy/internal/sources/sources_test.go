package sources

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMissingReplacedAndReconnectedRoot(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "photos")
	offline := filepath.Join(dir, "offline")
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.Mkdir(root, 0700))
	run := func(before string) (string, error) { return Check([]string{dir, "repository", before, root}) }
	stamp, err := run("-")
	must(err)
	_, err = run(stamp)
	must(err)
	must(os.WriteFile(filepath.Join(root, "photo"), []byte("photo"), 0600))
	must(os.Rename(root, offline))
	if _, err := run("-"); err == nil {
		t.Fatal("accepted a missing folder")
	}
	must(os.Mkdir(root, 0700))
	for _, before := range []string{"-", stamp, "-"} {
		if _, err := run(before); err == nil || !strings.Contains(err.Error(), root) {
			t.Fatalf("accepted replacement: %v", err)
		}
	}
	must(os.Remove(root))
	must(os.Rename(offline, root))
	after, err := run("-")
	must(err)
	if after != stamp {
		t.Fatal("adding a file changed the source identity")
	}
}

func TestSourceChangedBeforeFirstCommit(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state")
	first := map[string]identity{"docs": {Root: "drive1", Mounts: map[string]string{"docs/photos": "drive2"}}}
	later := map[string]identity{"docs": {Root: "drive1", Mounts: map[string]string{}}}
	stamp, err := check(path, "-", first)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := check(path, stamp, later); err == nil {
		t.Fatal("accepted an unmount during the first backup")
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("published state before a successful backup")
	}
	if _, err := check(path, stamp, first); err != nil {
		t.Fatal(err)
	}
	if _, err := check(path, "-", later); err == nil || !strings.Contains(err.Error(), "docs/photos") {
		t.Fatalf("missed nested mount: %v", err)
	}
	if err := os.WriteFile(path, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := check(path, "-", later); err == nil {
		t.Fatal("accepted damaged state")
	}
}

func TestExcludedMountsDoNotBlockBackups(t *testing.T) {
	root := t.TempDir()
	mount := filepath.Join(root, "run", "tmp")
	rules := exclusions{filepath.Join(root, "run")}
	previous := map[string]identity{root: {Root: "drive", Mounts: map[string]string{mount: "tmpfs"}}}
	current := map[string]identity{root: {Root: "drive"}}
	if !rules.skip(mount) || rules.skip(filepath.Join(root, "running")) || compare(previous, current, rules) != nil {
		t.Fatal("ignored mount affected backup")
	}
	if append(rules, "!"+mount).skip(mount) {
		t.Fatal("ignored re-inclusion")
	}
}
