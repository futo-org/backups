package sources

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

func volume(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	var st windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(windows.Handle(f.Fd()), &st); err != nil {
		return "", err
	}
	return fmt.Sprintf("%x/%x/%x", st.VolumeSerialNumber, st.FileIndexHigh, st.FileIndexLow), nil
}

func nested(root string, rules exclusions) (map[string]string, error) {
	out := map[string]string{}
	path, err := windows.UTF16PtrFromString(root)
	if err != nil {
		return nil, err
	}
	base := make([]uint16, 32768)
	if err := windows.GetVolumePathName(path, &base[0], uint32(len(base))); err != nil {
		return nil, err
	}
	if len(filepath.VolumeName(root)) > 2 {
		return out, nil
	}
	return out, walkVolumes(root, windows.UTF16ToString(base), rules, out, map[string]bool{})
}

func walkVolumes(root, base string, rules exclusions, out map[string]string, visiting map[string]bool) error {
	path, err := windows.UTF16PtrFromString(strings.TrimRight(base, string(filepath.Separator)) + string(filepath.Separator))
	if err != nil {
		return err
	}
	guid := make([]uint16, 256)
	if err := windows.GetVolumeNameForVolumeMountPoint(path, &guid[0], uint32(len(guid))); err != nil {
		return err
	}
	key := windows.UTF16ToString(guid)
	if visiting[key] {
		return nil
	}
	visiting[key] = true
	defer delete(visiting, key)
	name := make([]uint16, 32768)
	h, err := windows.FindFirstVolumeMountPoint(&guid[0], &name[0], uint32(len(name)))
	if errors.Is(err, windows.ERROR_NO_MORE_FILES) || errors.Is(err, windows.ERROR_NOT_SUPPORTED) || errors.Is(err, windows.ERROR_INVALID_FUNCTION) {
		return nil
	}
	if err != nil {
		return err
	}
	defer windows.FindVolumeMountPointClose(h)
	for {
		mount := filepath.Join(base, windows.UTF16ToString(name))
		if mount != root && within(root, mount) && !rules.skip(mount) {
			id, err := volume(mount)
			if err != nil {
				return err
			}
			out[mount] = id
			if err := walkVolumes(root, mount, rules, out, visiting); err != nil {
				return err
			}
		}
		err = windows.FindNextVolumeMountPoint(h, &name[0], uint32(len(name)))
		if errors.Is(err, windows.ERROR_NO_MORE_FILES) {
			return nil
		}
		if err != nil {
			return err
		}
	}
}
