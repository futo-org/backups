package main

import (
	"bytes"
	"context"
	"crypto/cipher"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

type request struct {
	hostOwner                                               string
	Action, Device, Repo, Key, Confirm, Time, Snapshot, Job string
	Full, Disabled                                          bool
}
type job struct {
	ID, Action, Phase, Name, Device, Code, URL string
	Started                                    time.Time
	Received, Added                            uint64
	Cached, Uploaded, Streamed                 int64
	UserCancelled, Caching, Spilled, Uploading bool
	Scheduled                                  bool
}
type event struct {
	Action, Name, Device, Status, Message, Snapshot, Transport, Repository string
	Started, Ended                                                         time.Time
	Bytes, Added                                                           uint64
	Cache                                                                  string
	Cached, Uploaded, Streamed                                             int64
	Spilled                                                                bool
	Scheduled                                                              bool
}
type state struct {
	Account       account
	Token         string            `json:",omitempty"`
	Password      string            `json:",omitempty"`
	Unlocked      map[string]string `json:",omitempty"`
	Initializing  map[string][32]byte
	Devices       map[string]device
	History       []event
	Snapshots     []snapshot
	Pending       *event
	CacheDisabled bool
	Uploads       []upload
}
type server struct {
	limits                                transferControl
	embedded, desktop, managed, switching bool
	mu                                    sync.Mutex
	dir, exports                          string
	data                                  state
	cloud                                 cloud
	storage                               storage
	vault                                 cipher.AEAD
	tool                                  runner
	active                                *job
	cancel                                context.CancelFunc
	done                                  chan struct{}
	message, warning, scanError           string
	lastScan                              time.Time
	sessions                              map[string]time.Time
}

func writePrivate(path string, b []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".save-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(b); err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err = os.Rename(f.Name(), path); err != nil {
		return err
	}
	dir, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}
func (s *server) load() error {
	raw, err := os.ReadFile(filepath.Join(s.dir, "state.json"))
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	if err == nil {
		if err = s.decodeState(raw); err != nil {
			return err
		}
	}
	if s.data.Devices == nil {
		s.data.Devices = map[string]device{}
	}
	for id, d := range s.data.Devices {
		d.Transport = ""
		s.data.Devices[id] = d
	}
	if s.data.Pending != nil {
		return s.recoverCapture()
	}
	return nil
}
func (st *state) record(e event) {
	st.Pending = nil
	st.History = append([]event{e}, st.History[:min(len(st.History), 99)]...)
}
func (s *server) change(update func(*state)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.changeLocked(update)
}
func (s *server) changeLocked(update func(*state)) error {
	original := s.data
	if s.managed {
		original.Token = ""
	}
	old, err := json.Marshal(original)
	if err != nil {
		return err
	}
	var next state
	if err = json.Unmarshal(old, &next); err != nil {
		return err
	}
	next.Token = s.data.Token
	update(&next)
	disk := next
	if s.managed {
		disk.Token = ""
	}
	raw, err := json.Marshal(disk)
	if err != nil {
		return err
	}
	if bytes.Equal(raw, old) {
		s.data = next
		return nil
	}
	if s.saveState(next) != nil {
		return errors.New("Cannot save server state. Check the data volume.")
	}
	s.data = next
	return nil
}
func (s *server) progress(update func(*job)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.active != nil {
		update(s.active)
	}
}
func (st *state) clearSchedules() {
	for id, d := range st.Devices {
		d.Schedule = ""
		d.Destination = ""
		d.LastAttempt = ""
		d.LastSuccess = time.Time{}
		d.LastRepo = ""
		st.Devices[id] = d
	}
}

var phases = map[string]string{
	"scan": "Looking for devices", "pair": "Checking device trust", "wifi": "Enabling Wi-Fi sync", "inspect": "Reading device settings", "encrypt": "Checking encryption",
	"login": "Requesting sign-in code", "refresh": "Refreshing FUTO Cloud", "logout": "Disconnecting FUTO Cloud", "create": "Creating device repository", "open": "Opening device repository",
	"cache": "Saving cache preference", "upload": "Resuming upload to FUTO Cloud", "backup": "Checking trust and encryption", "export": "Restoring and verifying the backup", "schedule": "Saving schedule", "forget": "Removing this device from the dashboard",
}

func (s *server) start(ctx context.Context, r request, automatic bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.managed && (r.Action == "login" || r.Action == "logout") {
		return errors.New("Manage sign-in in FUTO Backups.")
	}
	if s.switching || !automatic && !s.matchesHost(r.hostOwner) {
		return errors.New("Updating the FUTO account. Try again shortly.")
	}
	if s.active != nil {
		return errors.New("A task is already running.")
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	now := time.Now()
	if automatic && r.Action == "backup" && (r.Device == "" || r.Device != due(s.data, now)) {
		return errors.New("No backup due.")
	}
	if r.Action == "cancel" || phases[r.Action] == "" {
		return errors.New("Unknown action.")
	}
	d, known := s.data.Devices[strings.ToLower(r.Device)]
	if slices.Contains([]string{"backup", "pair", "inspect", "wifi", "encrypt", "schedule", "forget"}, r.Action) {
		if !known || !validID.MatchString(d.ID) {
			return errors.New("Choose a listed device.")
		}
		if d.Transport == "" && r.Action != "schedule" && r.Action != "forget" {
			return errors.New("The device is offline. Reconnect it first.")
		}
	}
	if r.Action == "create" {
		if !known || !d.Paired || !validID.MatchString(d.ID) {
			return errors.New("Pair the device before creating its repository.")
		}
		if found, conflict := s.data.Account.forDevice(d.ID); conflict || found.ID != "" {
			return errors.New("This device already has a repository.")
		}
	}
	if r.Action == "upload" {
		_, password := s.data.credentials(r.Repo)
		if !cacheID.MatchString(r.Job) || r.Repo == "" || password == "" ||
			automatic && s.data.nextUpload(now) != r.Job {
			return errors.New("Open the original repository to resume this upload.")
		}
		i := slices.IndexFunc(s.data.Uploads, func(u upload) bool { return u.Cache == r.Job && u.Repository == r.Repo })
		if i < 0 {
			return errors.New("Upload is no longer pending.")
		}
		d = s.data.Devices[strings.ToLower(s.data.Uploads[i].Device)]
		if !validID.MatchString(d.ID) {
			return errors.New("Saved device missing.")
		}
	}
	if r.Action == "backup" || r.Action == "forget" {
		if s.data.Pending != nil {
			return errors.New("Restart the server to recover the interrupted backup first.")
		}
		if s.data.waiting(d.ID) {
			return errors.New("Finish the pending upload for this device first.")
		}
	}
	if r.Action == "login" && s.data.Token != "" {
		return errors.New("Sign out of this account first.")
	}
	if slices.Contains([]string{"open", "create", "refresh", "logout"}, r.Action) && s.data.Token == "" {
		return errors.New("Sign in to FUTO Cloud first.")
	}
	if r.Action == "backup" || r.Action == "export" || r.Action == "schedule" && r.Time != "" {
		expected := s.data.destination(d.ID)
		if r.Action == "export" && s.data.Token != "" && s.data.Password != "" {
			expected = s.data.Account.Selected.ID
		}
		if expected == "" || r.Repo != expected {
			return errors.New("Open the intended FUTO Devices repository first.")
		}
		if r.Action != "export" && !d.Paired {
			return errors.New("Pair the device over USB first.")
		}
	}
	if r.Action == "schedule" && r.Time != "" && !clockTime.MatchString(r.Time) {
		return errors.New("Choose a time in 24-hour format.")
	}
	if r.Action == "backup" {
		cache := s.prepareCache(s.data)
		if err := s.changeLocked(func(n *state) {
			if automatic {
				d.LastAttempt = now.Format(time.DateOnly)
				n.Devices[strings.ToLower(d.ID)] = d
			}
			n.Pending = &event{Action: "backup", Cache: cache, Device: d.ID, Name: d.Name, Started: now, Transport: d.Transport, Repository: r.Repo, Scheduled: automatic}
		}); err != nil {
			if cache != "" {
				_ = os.Remove(s.cachePath(cache))
			}
			return err
		}
	}
	limit := 2 * time.Minute
	switch r.Action {
	case "backup", "export", "upload":
		limit = 12 * time.Hour
	case "login", "open", "create", "refresh":
		limit = 30 * time.Minute
	}
	runCtx, cancel := context.WithTimeout(ctx, limit)
	s.active = &job{ID: randomHex(16), Action: r.Action, Name: d.Name, Device: d.ID, Phase: phases[r.Action], Started: now, Scheduled: automatic}
	s.cancel = cancel
	s.done = make(chan struct{})
	if !automatic || r.Action != "scan" {
		s.message = ""
		s.warning = ""
	}
	st := s.data
	if r.Action == "upload" || r.Action == "backup" {
		st.Account.Selected, st.Password = st.credentials(r.Repo)
	}
	go s.perform(runCtx, cancel, st, d, r, automatic)
	return nil
}

func (s *server) perform(ctx context.Context, cancel context.CancelFunc, st state, d device, r request, automatic bool) {
	defer cancel()
	result := receipt{}
	var e event
	var keep bool
	var err error
	switch r.Action {
	case "scan":
		err = s.scan(ctx, st)
	case "login":
		err = s.login(ctx)
	case "refresh":
		err = s.refresh(ctx, st)
	case "logout":
		err = s.change(func(n *state) {
			n.Account = account{}
			n.Unlocked = nil
			n.Token = ""
			n.Password = ""
			n.Snapshots = nil
			n.clearSchedules()
		})
		if err == nil && s.cloud.call(ctx, st.Token, "GET", "auth/logout", nil, nil) != nil {
			err = errors.New("Signed out locally. Check your FUTO account to revoke this server online.")
		}
	case "open", "create":
		err = s.selectRepo(ctx, st, r)
	case "inspect":
		_, err = s.inspect(ctx, d, "status")
	case "pair", "wifi", "encrypt":
		err = s.setup(ctx, d, r)
	case "schedule", "forget":
		err = s.change(func(n *state) {
			id := strings.ToLower(d.ID)
			if r.Action == "forget" {
				delete(n.Devices, id)
				return
			}
			if d.Destination != r.Repo {
				d.LastAttempt = ""
			}
			d.Schedule = r.Time
			d.Destination = r.Repo
			n.Devices[id] = d
		})
	case "cache":
		err = s.change(func(n *state) { n.CacheDisabled = r.Disabled })
	case "upload":
		for _, u := range st.Uploads {
			if u.Cache == r.Job {
				e = u.event
				break
			}
		}
		keep = true
		result, err = s.upload(ctx, st, e)
	case "backup":
		e = *st.Pending
		d, err = s.inspect(ctx, d, "status")
		if err == nil && d.Encryption != 1 {
			err = errors.New("Enable Apple backup encryption over USB before backing up.")
		}
		if err == nil {
			s.progress(func(j *job) { j.Phase = "Waiting for the device. Approve any backup prompt." })
			result, err = s.stream(ctx, st, d, r.Full, e.Cache, false)
			if e.Cache != "" {
				ready, markerErr := s.readReady(&e)
				keep = ready || markerErr != nil
				if markerErr != nil {
					err = markerErr
				} else if ready {
					e.Ended = time.Now()
					if ctx.Err() == nil {
						result, err = s.upload(ctx, st, e)
					} else {
						err = ctx.Err()
					}
				} else if err == nil {
					err = errors.New("The device backup did not finish saving.")
				}
			}
		}
	case "export":
		err = s.export(ctx, st, r.Snapshot)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	defer close(s.done)
	if r.Action == "scan" {
		s.lastScan = time.Now()
		s.scanError = ""
		if err != nil {
			s.scanError = err.Error()
		}
		if automatic {
			s.active = nil
			s.cancel = nil
			return
		}
	}
	status := "Completed"
	if err != nil {
		status = "Failed"
		if errors.Is(ctx.Err(), context.Canceled) {
			status = "Cancelled"
			err = errors.New("Cancelled. Refresh recovery points before retrying.")
		}
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			err = errors.New("The operation timed out. Check the connection.")
		}
		s.warning = err.Error()
	} else {
		s.message = map[string]string{"cache": "Cache preference saved.", "upload": "Upload complete. Recovery point saved.", "login": "Signed in. Open or create a device repository.", "create": "Repository ready.", "open": "Repository opened.", "logout": "Disconnected from FUTO Cloud.", "refresh": "Cloud account refreshed.", "backup": "Backup complete. Recovery point saved.", "export": "Verified export ready in the exports volume.", "pair": "Device paired.", "wifi": "Wi-Fi sync enabled. Unplug the device to test discovery.", "encrypt": "Apple backup encryption enabled.", "schedule": "Schedule saved.", "forget": "Device removed. Cloud backups remain available.", "inspect": "Device status updated."}[r.Action]
	}
	if r.Action == "backup" || r.Action == "upload" {
		s.finishBackup(e, d, status, result, err, keep)
	}
	s.active = nil
	s.cancel = nil
}

func (s *server) monitor(ctx context.Context) {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for {
		s.mu.Lock()
		id := due(s.data, time.Now())
		uploadID := s.data.nextUpload(time.Now())
		repo := s.data.destination(id)
		if uploadID != "" {
			for _, u := range s.data.Uploads {
				if u.Cache == uploadID {
					repo = u.Repository
					break
				}
			}
		}
		scan := time.Since(s.lastScan) > 20*time.Second
		healthy := s.scanError == ""
		s.mu.Unlock()
		if uploadID != "" {
			_ = s.start(ctx, request{Action: "upload", Job: uploadID, Repo: repo}, true)
		} else if scan {
			_ = s.start(ctx, request{Action: "scan"}, true)
		} else if id != "" && healthy {
			_ = s.start(ctx, request{Action: "backup", Device: id, Repo: repo}, true)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
