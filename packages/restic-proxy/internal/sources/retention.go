package sources

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type totals struct{ Files, Bytes uint64 }
type sizes struct {
	Selection string
	Sources   map[string]totals
}

func (now totals) suspicious(old totals) bool {
	return (old.Files > 0 && now.Files == 0) || (old.Files >= 20 && now.Files <= old.Files/2) || (old.Bytes >= 1<<30 && now.Bytes <= old.Bytes/2)
}

func compareSizes(path string, now sizes) error {
	var previous sizes
	raw, err := os.ReadFile(path)
	if err == nil {
		if json.Unmarshal(raw, &previous) != nil || previous.Sources == nil || previous.Selection == "" {
			return fmt.Errorf("cannot verify earlier backup sizes in %s", path)
		}
		if now.Selection == previous.Selection {
			var changes []string
			for root, count := range now.Sources {
				old := previous.Sources[root]
				if count.suspicious(old) {
					changes = append(changes, fmt.Sprintf("%s (%d to %d files, %d to %d bytes)", root, old.Files, count.Files, old.Bytes, count.Bytes))
				}
			}
			if len(changes) > 0 {
				return fmt.Errorf("automatic deletion paused because much less was backed up from %s. Restore the missing files or verify the deletions before moving %s aside", strings.Join(changes, ", "), path)
			}
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	raw, err = json.Marshal(now)
	if err != nil {
		return err
	}
	return save(path, raw)
}

func snapshotPath(root string) string {
	p := filepath.ToSlash(filepath.Clean(root))
	if p == "." {
		return "" // A disk snapshot of the entire Data volume lists files directly under /.
	}
	if runtime.GOOS == "windows" {
		p = "/" + strings.TrimLeft(strings.Replace(p, ":", "", 1), "/")
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return strings.TrimSuffix(p, "/")
}

func countListing(r io.Reader, counts map[string]totals) error {
	decoder := json.NewDecoder(r)
	roots := make(map[string]string)
	aliases := map[string]string{}
	if raw := os.Getenv("FUTO_SNAPSHOT_PATHS"); raw != "" {
		if err := json.Unmarshal([]byte(raw), &aliases); err != nil {
			return err
		}
	}
	for root := range counts {
		name := root
		if path, ok := aliases[root]; ok {
			name = path
		}
		roots[root] = snapshotPath(name)
	}
	var header struct{ Tree string }
	if err := decoder.Decode(&header); err != nil || header.Tree == "" {
		return errors.New("invalid snapshot listing")
	}
	for {
		var node struct {
			Type, Path string
			Size       uint64
		}
		err := decoder.Decode(&node)
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		if node.Type != "file" {
			continue
		}
		matched := false
		for root, prefix := range roots {
			if node.Path == prefix || strings.HasPrefix(node.Path, prefix+"/") {
				value := counts[root]
				value.Files++
				value.Bytes += node.Size
				counts[root] = value
				matched = true
			}
		}
		if !matched {
			return errors.New("snapshot paths do not match selected sources")
		}
	}
}

func listSnapshot(restic, id, cache string, counts map[string]totals) error {
	parent, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	ctx, cancel := context.WithTimeout(parent, 30*time.Minute)
	defer cancel()
	args := []string{"ls", "--json", "--no-lock"}
	if cache != "" {
		args = append(args, "--cache-dir", cache)
	}
	cmd := exec.CommandContext(ctx, restic, append(args, id)...)
	var diagnostic strings.Builder
	cmd.Stderr = &diagnostic
	reader, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	err = countListing(reader, counts)
	if err != nil {
		cancel()
	}
	err = errors.Join(err, cmd.Wait())
	if message := strings.TrimSpace(diagnostic.String()); err != nil && message != "" {
		return fmt.Errorf("%s: %w", message, err)
	}
	return err
}

func CheckRetention(args []string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	return checkRetention(args, filepath.Join(filepath.Dir(exe), "restic"))
}

func checkRetention(args []string, restic string) error {
	if len(args) < 8 || args[1] == "" {
		return errors.New("expected state directory, repository, exclusions, snapshot, cache, counts and sources")
	}
	dir, repo, selection, id, cache := args[0], args[1], args[2], args[3], args[4]
	files, errFiles := strconv.ParseUint(args[5], 10, 64)
	bytes, errBytes := strconv.ParseUint(args[6], 10, 64)
	if _, err := hex.DecodeString(id); err != nil || len(id) < 8 || len(id) > 64 || errFiles != nil || errBytes != nil {
		return errors.New("cannot verify the backup summary, keeping previous snapshots")
	}
	counts := map[string]totals{}
	for _, root := range args[7:] {
		counts[root] = totals{}
	}
	if len(counts) == 1 {
		counts[args[7]] = totals{files, bytes}
	} else if err := listSnapshot(restic, id, cache, counts); err != nil {
		return fmt.Errorf("cannot verify backed up folders, keeping previous snapshots: %w", err)
	}
	return compareSizes(filepath.Join(dir, "backup-sizes", digest([]byte(repo))+".json"), sizes{digest([]byte(selection)), counts})
}
