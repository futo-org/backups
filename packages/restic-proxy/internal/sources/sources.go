package sources

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type identity struct {
	Root   string
	Mounts map[string]string
}

type baseline struct {
	Sources map[string]identity
}

func digest(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }

func within(root, name string) bool {
	rel, err := filepath.Rel(root, name)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator))
}

type exclusions []string

func (rules exclusions) skip(mount string) bool {
	excluded := false
	for _, pattern := range rules {
		include := strings.HasPrefix(pattern, "!")
		pattern = strings.TrimPrefix(pattern, "!")
		for dir := mount; ; dir = filepath.Dir(dir) {
			candidate := dir
			if strings.HasPrefix(pattern, "**/") {
				candidate = filepath.Base(dir)
			}
			match, err := filepath.Match(filepath.FromSlash(strings.TrimPrefix(pattern, "**/")), candidate)
			if err == nil && match {
				excluded = !include
				break
			}
			if filepath.Dir(dir) == dir {
				break
			}
		}
	}
	return excluded
}

func observe(paths []string, rules exclusions) (map[string]identity, error) {
	current := make(map[string]identity, len(paths))
	for _, name := range paths {
		if !filepath.IsAbs(name) {
			return nil, fmt.Errorf("absolute backup path required: %s", name)
		}
		root, err := filepath.EvalSymlinks(name)
		if err != nil {
			return nil, fmt.Errorf("backup source unavailable, reconnect %s: %w", name, err)
		}
		id, err := volume(root)
		if err != nil {
			return nil, fmt.Errorf("cannot identify the drive for %s: %w", name, err)
		}
		mounts, err := nested(root, rules)
		if err != nil {
			return nil, fmt.Errorf("cannot check mounted folders under %s: %w", name, err)
		}
		current[name] = identity{Root: id, Mounts: mounts}
	}
	return current, nil
}

func compare(previous, current map[string]identity, rules exclusions) error {
	for path, now := range current {
		old, ok := previous[path]
		if !ok {
			continue
		}
		if now.Root != old.Root {
			return fmt.Errorf("the backup source at %s was replaced or disconnected", path)
		}
		for mount, id := range old.Mounts {
			if now.Mounts[mount] != id && !rules.skip(mount) {
				return fmt.Errorf("the mounted folder at %s was replaced or disconnected", mount)
			}
		}
	}
	return nil
}

func save(path string, value []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".pending-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	_, err = tmp.Write(value)
	if err == nil {
		err = tmp.Sync()
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

func Check(args []string) (string, error) {
	if len(args) < 4 || args[1] == "" {
		return "", errors.New("expected state directory, repository, previous fingerprint and source paths")
	}
	dir, repo, before, paths := args[0], args[1], args[2], args[3:]
	var rules exclusions
	for len(paths) >= 2 && paths[0] == "--exclude" {
		rules = append(rules, paths[1])
		paths = paths[2:]
	}
	if len(paths) == 0 {
		return "", errors.New("missing source paths")
	}
	current, err := observe(paths, rules)
	if err != nil {
		return "", err
	}
	return check(filepath.Join(dir, "backup-sources", digest([]byte(repo))+".json"), before, current, rules...)
}

func check(path, before string, current map[string]identity, rules ...string) (string, error) {
	var previous baseline
	buf, err := os.ReadFile(path)
	if err == nil {
		if json.Unmarshal(buf, &previous) != nil || previous.Sources == nil {
			return "", fmt.Errorf("unreadable backup source record %s", path)
		}
		if err := compare(previous.Sources, current, rules); err != nil {
			return "", fmt.Errorf("%w. Reconnect the original drive or verify the replacement before resetting %s", err, path)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	next, err := json.Marshal(baseline{Sources: current})
	if err != nil {
		return "", err
	}
	stamp := digest(next)
	if before == "-" {
		return stamp, nil
	}
	if stamp != before {
		return "", errors.New("mounted folders changed during backup. Reconnect the original drives and retry")
	}
	if err := save(path, next); err != nil {
		return "", err
	}
	return stamp, nil
}
