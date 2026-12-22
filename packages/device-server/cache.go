package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

var cacheID = regexp.MustCompile("^[0-9a-f]{32}$")

type upload struct {
	event
	Attempts int
	RetryAt  time.Time
	Paused   bool
}

type cacheStatus struct {
	Enabled, Available   bool
	Free, Reserve, Limit int64
}

func setting(name string, fallback int64) int64 {
	n, err := strconv.ParseInt(os.Getenv(name), 10, 64)
	if err != nil || n < 0 {
		return fallback
	}
	return n
}

func (s *server) cacheStatus(st state) cacheStatus {
	info := cacheStatus{Enabled: !st.CacheDisabled, Reserve: setting("FUTO_CACHE_RESERVE_BYTES", 5<<30), Limit: setting("FUTO_CACHE_LIMIT_BYTES", 0)}
	var fs syscall.Statfs_t
	if syscall.Statfs(s.dir, &fs) == nil && fs.Bsize > 0 {
		info.Free = int64(fs.Bavail) * int64(fs.Bsize)
		info.Available = info.Free > info.Reserve && info.Free-info.Reserve > 16<<20
	}
	return info
}

func (s *server) cachePath(id string) string {
	if !cacheID.MatchString(id) {
		return ""
	}
	return filepath.Join(s.dir, "cache-"+id)
}

func (s *server) prepareCache(st state) string {
	c := s.cacheStatus(st)
	if !c.Enabled || !c.Available {
		return ""
	}
	id := randomHex(16)
	if os.Mkdir(s.cachePath(id), 0700) != nil {
		return ""
	}
	return id
}

func (s *server) readReady(e *event) (bool, error) {
	if e.Cache == "" {
		return false, nil
	}
	dir := s.cachePath(e.Cache)
	if dir == "" {
		return false, errors.New("Invalid upload identifier.")
	}
	raw, err := os.ReadFile(filepath.Join(dir, "ready.json"))
	if os.IsNotExist(err) {
		return false, nil
	}
	var m struct {
		receipt
		Cached, Uploaded, Streamed int64
		Spilled                    bool
	}
	if err != nil || json.Unmarshal(raw, &m) != nil || !snapshotID.MatchString(m.Snapshot) || m.Bytes == 0 || m.Cached <= 0 {
		return false, errors.New("Cannot read the saved upload. Check the data volume.")
	}
	if e.Snapshot != "" && e.Snapshot != m.Snapshot {
		return false, errors.New("The saved upload has changed. Check the data volume.")
	}
	e.Snapshot, e.Bytes, e.Added = m.Snapshot, m.Bytes, m.Added
	e.Cached, e.Spilled, e.Streamed = m.Cached, m.Spilled, m.Streamed
	e.Uploaded = max(e.Uploaded, m.Uploaded)
	return true, nil
}

func (st state) waiting(device string) bool {
	return slices.ContainsFunc(st.Uploads, func(u upload) bool { return strings.EqualFold(u.Device, device) })
}

func (st state) nextUpload(now time.Time) string {
	if st.Token != "" {
		for _, u := range st.Uploads {
			if _, password := st.credentials(u.Repository); password != "" && !u.Paused && !now.Before(u.RetryAt) {
				return u.Cache
			}
		}
	}
	return ""
}

func (st *state) queue(e event, paused bool, now time.Time) {
	u := upload{event: e, Paused: paused}
	st.Uploads = slices.DeleteFunc(st.Uploads, func(old upload) bool {
		if old.Cache != e.Cache {
			return false
		}
		u.Attempts = old.Attempts
		return true
	})
	u.Status = "Waiting for upload"
	if paused {
		u.Status = "Upload paused"
	} else if !now.IsZero() {
		u.RetryAt = now.Add(min(time.Hour, time.Minute<<min(6, u.Attempts)))
		u.Attempts++
	}
	st.Uploads = append(st.Uploads, u)
	st.Pending = nil
}

func (s *server) recoverCapture() error {
	e := *s.data.Pending
	ready, err := s.readReady(&e)
	if err != nil {
		return err
	}
	err = s.change(func(n *state) {
		if ready {
			e.Ended = time.Now()
			if info, err := os.Stat(filepath.Join(s.cachePath(e.Cache), "ready.json")); err == nil {
				e.Ended = info.ModTime()
			}
			n.queue(e, false, time.Time{})
			return
		}
		e.Ended = time.Now()
		e.Status = "Interrupted"
		e.Message = "Server restarted during capture. Reconnect the device to try again."
		if e.Cache == "" {
			e.Message = "Server restarted. Check recovery points before retrying."
		}
		n.record(e)
	})
	if err == nil && !ready && e.Cache != "" {
		return os.RemoveAll(s.cachePath(e.Cache))
	}
	return err
}

func (s *server) finishBackup(e event, d device, status string, result receipt, err error, keep bool) {
	e.Status = status
	e.Message = s.warning
	e.Uploaded = max(e.Uploaded, s.active.Uploaded)
	e.Streamed = max(e.Streamed, s.active.Streamed)
	if e.Ended.IsZero() {
		e.Ended = time.Now()
	}
	if err == nil {
		e.Snapshot, e.Bytes, e.Added = result.Snapshot, result.Bytes, result.Added
		if e.Cache != "" {
			e.Uploaded = e.Cached + e.Streamed
		}
	}
	saveErr := s.changeLocked(func(n *state) {
		if err != nil && keep {
			if status == "Cancelled" {
				if s.active.UserCancelled {
					e.Message = "Upload paused. Resume whenever you’re ready."
				} else {
					e.Message = "Upload interrupted. The server will retry automatically."
				}
			}
			n.queue(e, s.active.UserCancelled, time.Now())
			return
		}
		if err == nil {
			d.LastSuccess = e.Ended
			d.LastRepo = e.Repository
			n.Devices[strings.ToLower(d.ID)] = d
			if n.Account.Selected.ID == e.Repository {
				point := snapshot{ID: e.Snapshot, Time: e.Ended, Hostname: d.Name, Paths: []string{"/ready"}, Tags: []string{"futo-iphone-v2"}}
				point.Summary.Total = e.Bytes
				point.Summary.Added = e.Added
				n.Snapshots = slices.DeleteFunc(n.Snapshots, func(p snapshot) bool { return p.ID == point.ID })
				n.Snapshots = append([]snapshot{point}, n.Snapshots...)
				slices.SortFunc(n.Snapshots, func(a, b snapshot) int { return b.Time.Compare(a.Time) })
			}
			if e.Cache != "" {
				n.Uploads = slices.DeleteFunc(n.Uploads, func(u upload) bool { return u.Cache == e.Cache })
			}
		}
		n.record(e)
	})
	if saveErr != nil {
		s.message = ""
		s.warning = "Could not save the backup result. Check free space and restart the service."
		return
	}
	if err != nil && keep {
		s.warning = ""
		return
	}
	if e.Cache != "" {
		if os.RemoveAll(s.cachePath(e.Cache)) != nil {
			s.warning = "Could not clear the finished cache. Check the data volume."
		}
	}
}
