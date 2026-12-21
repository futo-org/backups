package sources

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"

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

func nested(root string) (map[string]string, error) {
	out := map[string]string{}
	path, err := windows.UTF16PtrFromString(root)
	if err != nil {
		return nil, err
	}
	base := make([]uint16, 32768)
	if err := windows.GetVolumePathName(path, &base[0], uint32(len(base))); err != nil {
		return nil, err
	}
	name := make([]uint16, 32768)
	h, err := windows.FindFirstVolumeMountPoint(&base[0], &name[0], uint32(len(name)))
	if errors.Is(err, windows.ERROR_NO_MORE_FILES) || errors.Is(err, windows.ERROR_NOT_SUPPORTED) || errors.Is(err, windows.ERROR_INVALID_FUNCTION) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	defer windows.FindVolumeMountPointClose(h)
	for {
		mount := filepath.Join(windows.UTF16ToString(base), windows.UTF16ToString(name))
		if mount != root && within(root, mount) {
			id, err := volume(mount)
			if err != nil {
				return nil, err
			}
			out[mount] = id
		}
		err = windows.FindNextVolumeMountPoint(h, &name[0], uint32(len(name)))
		if errors.Is(err, windows.ERROR_NO_MORE_FILES) {
			return out, nil
		}
		if err != nil {
			return nil, err
		}
	}
}
