package sources

import (
	"fmt"
	"syscall"
	"unsafe"

	"golang.org/x/sys/unix"
)

func volume(path string) (string, error) {
	p, err := unix.BytePtrFromString(path)
	if err != nil {
		return "", err
	}
	attrs := [6]uint32{5, 0, unix.ATTR_VOL_INFO | unix.ATTR_VOL_UUID}
	var result struct {
		Length uint32
		UUID   [16]byte
	}
	_, _, errno := syscall.Syscall6(unix.SYS_GETATTRLIST, uintptr(unsafe.Pointer(p)), uintptr(unsafe.Pointer(&attrs)), uintptr(unsafe.Pointer(&result)), unsafe.Sizeof(result), 0, 0)
	if errno != 0 {
		return "", errno
	}
	var st unix.Stat_t
	if err := unix.Stat(path, &st); err != nil {
		return "", err
	}
	return fmt.Sprintf("%x/%x", result.UUID, st.Ino), nil
}

func nested(root string, rules exclusions) (map[string]string, error) {
	count, err := unix.Getfsstat(nil, unix.MNT_NOWAIT)
	if err != nil {
		return nil, err
	}
	mounts := make([]unix.Statfs_t, count+16)
	n, err := unix.Getfsstat(mounts, unix.MNT_NOWAIT)
	if err != nil {
		return nil, err
	}
	out := map[string]string{}
	for _, m := range mounts[:n] {
		mount := unix.ByteSliceToString(m.Mntonname[:])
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
