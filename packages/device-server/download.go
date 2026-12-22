package main

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"time"
)

func (s *server) download(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" || r.Header.Get("Content-Type") != "application/x-www-form-urlencoded" {
		http.Error(w, "Invalid download request", 400)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	if err := r.ParseForm(); err != nil {
		http.Error(w, "Invalid form", 400)
		return
	}
	id := r.PostForm.Get("snapshot")
	s.mu.Lock()
	allowed := s.matchesHost(r.Header.Get("X-Futo-Device-Owner")) && (!s.managed || s.data.Token != "") && (s.embedded || time.Now().Before(s.sessions[r.PostForm.Get("session")])) && snapshotID.MatchString(id) &&
		slices.ContainsFunc(s.data.Snapshots, func(point snapshot) bool { return point.ID == id })
	s.mu.Unlock()
	if !allowed {
		http.Error(w, "Open this recovery point in the dashboard first.", 403)
		return
	}
	dir, err := os.OpenRoot(filepath.Join(s.exports, id))
	if err != nil {
		http.Error(w, "Export the backup first.", 404)
		return
	}
	defer dir.Close()
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=\"FUTO-Devices-%s.zip\"", id[:12]))
	zw := zip.NewWriter(w)
	err = fs.WalkDir(dir.FS(), "MobileSync", func(path string, e fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if e.IsDir() {
			return nil
		}
		if !e.Type().IsRegular() {
			return errors.New("unexpected file type")
		}
		f, err := dir.Open(path)
		if err != nil {
			return err
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil {
			return err
		}
		hdr, err := zip.FileInfoHeader(info)
		if err != nil {
			return err
		}
		hdr.Name = path
		hdr.Method = zip.Store
		out, err := zw.CreateHeader(hdr)
		if err != nil {
			return err
		}
		_, err = io.CopyN(out, f, info.Size())
		return err
	})
	if err != nil || zw.Close() != nil {
		panic(http.ErrAbortHandler)
	}
}
