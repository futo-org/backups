package sources

import (
	"fmt"
	"os"
	"strings"

	"golang.org/x/sys/unix"
)

func volume(path string) (string, error) {
	var fs unix.Statfs_t
	if err := unix.Statfs(path, &fs); err != nil {
		return "", err
	}
	var st unix.Stat_t
	if err := unix.Stat(path, &st); err != nil {
		return "", err
	}
	return fmt.Sprintf("%x/%x/%x", fs.Type, fs.Fsid.Val, st.Ino), nil
}

func nested(root string, rules exclusions) (map[string]string, error) {
	buf, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		return nil, err
	}
	out := map[string]string{}
	unescape := strings.NewReplacer(`\040`, " ", `\011`, "\t", `\012`, "\n", `\134`, "\\")
	for line := range strings.SplitSeq(string(buf), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 6 {
			continue
		}
		mount := unescape.Replace(fields[4])
		if mount == root || !within(root, mount) || rules.skip(mount) {
			continue
		}
		id, err := volume(mount)
		if err != nil {
			return nil, err
		}
		out[mount] = id
	}
	return out, nil
}
