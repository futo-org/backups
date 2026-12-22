package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const testID = "00000000-0000000000000001"
const otherID = "00000000-0000000000000002"
const testKey = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"
const testRepo = "0b6a1f6e-3c1d-4c2a-9f7e-5d4b3a2c1e0f"

func fixture(t *testing.T) *server {
	t.Helper()
	c := cloud{root: "http://127.0.0.1:9117/api", client: &http.Client{Timeout: 4 * time.Second}}
	s := &server{dir: t.TempDir(), exports: t.TempDir(), tool: simulated, cloud: c, storage: c.withProxy}
	vault, err := credentialStore(filepath.Join(t.TempDir(), "keys"))
	if err != nil {
		t.Fatal(err)
	}
	s.vault = vault
	if err := s.load(); err != nil {
		t.Fatal(err)
	}
	return s
}
func simulated(ctx context.Context, env []string, name string, args ...string) (string, error) {
	switch name {
	case "idevice_id":
		if args[0] == "-l" {
			return testID, nil
		}
		return testID + "\n" + otherID + "\n--invalid", nil
	case "ideviceinfo":
		if args[0] == "-n" {
			return "Studio iPhone", nil
		}
		return "Family iPad", nil
	case "idevicepair":
		return "", nil
	case "device-options":
		return "1 1", nil
	}
	return "", errors.New("unexpected test command")
}
func runJob(t *testing.T, s *server, r request) {
	t.Helper()
	if err := s.start(t.Context(), r, false); err != nil {
		t.Fatal(err)
	}
	<-s.done
	if s.warning != "" {
		t.Fatalf("%s failed: %s", r.Action, s.warning)
	}
}
func TestKeyMatchesDesktop(t *testing.T) {
	key, err := repoPassword(strings.ToUpper(testKey[:32])+" - \n"+testKey[32:], testRepo)
	if err != nil || key != "9098804fe7a3943840f958fe8d7715cf7806b26f846e1bc977a52569fdb0bf5f" {
		t.Fatal("wrong recovery key derivation")
	}
	if _, err = repoPassword("bad", testRepo); err == nil {
		t.Fatal("bad key accepted")
	}
}
func TestDiscoveryAndSchedules(t *testing.T) {
	s := fixture(t)
	runJob(t, s, request{Action: "scan"})
	if len(s.data.Devices) != 2 || s.data.Devices[testID].Transport != "usb" || s.data.Devices[otherID].Transport != "wifi" {
		t.Fatal("device selection")
	}
	runJob(t, s, request{Action: "pair", Device: testID})
	if !s.data.Devices[testID].Paired {
		t.Fatal("missing pair")
	}
	s.data.Account.Selected = repository{ID: testRepo, Name: deviceRepositoryName("", testID)}
	s.data.Account.Repositories = []repository{s.data.Account.Selected}
	s.data.Token = "synthetic"
	s.data.Password = "synthetic"
	runJob(t, s, request{Action: "schedule", Device: testID, Repo: testRepo, Time: "12:30"})
	now := time.Date(2026, 12, 19, 12, 30, 0, 0, time.UTC)
	if due(s.data, now) != testID || due(s.data, now.Add(-time.Minute)) != "" {
		t.Fatal("schedule boundary")
	}
	d := s.data.Devices[testID]
	d.LastAttempt = now.Format(time.DateOnly)
	s.data.Devices[testID] = d
	if due(s.data, now) != "" || due(s.data, now.Add(24*time.Hour)) != testID {
		t.Fatal("schedule repeated")
	}
	s.data.Account.Selected.ID = "another"
	if due(s.data, now.Add(24*time.Hour)) != "" {
		t.Fatal("cross-repository schedule")
	}
	s.data = state{}
	if err := s.load(); err != nil {
		t.Fatal(err)
	}
	if s.data.Devices[testID].Schedule != "12:30" || due(s.data, now) != "" {
		t.Fatal("stale connection used after restart")
	}
}
func TestRefusesUnencryptedAndRestart(t *testing.T) {
	s := fixture(t)
	runJob(t, s, request{Action: "scan"})
	runJob(t, s, request{Action: "pair", Device: testID})
	s.data.Account.Selected = repository{ID: testRepo, Name: deviceRepositoryName("", testID)}
	s.data.Account.Repositories = []repository{s.data.Account.Selected}
	s.data.Token = "test"
	s.data.Password = "test"
	s.tool = func(ctx context.Context, env []string, name string, args ...string) (string, error) {
		if name == "device-options" {
			return "0 1", nil
		}
		return simulated(ctx, env, name, args...)
	}
	s.storage = func(context.Context, state, func([]string) error) error { panic("unencrypted data reached storage") }
	if err := s.start(t.Context(), request{Action: "backup", Device: testID, Repo: testRepo}, false); err != nil {
		t.Fatal(err)
	}
	<-s.done
	if s.data.History[0].Status != "Failed" || len(s.data.Snapshots) != 0 {
		t.Fatal("failed run was published")
	}
	if err := s.change(func(n *state) { n.Pending = &event{Action: "backup", Device: testID} }); err != nil {
		t.Fatal(err)
	}
	if err := s.load(); err != nil || s.data.Pending != nil || s.data.History[0].Status != "Interrupted" {
		t.Fatal("interruption was lost")
	}
}
func TestDashboardAccess(t *testing.T) {
	s := fixture(t)
	s.data.Token = "never-return-this"
	s.data.Password = "local-only-secret"
	h := s.routes(t.Context())
	do := func(endpoint, payload, token, origin string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "http://localhost:8765/api/"+endpoint, strings.NewReader(payload))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Futo-Devices", "1")
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	code := randomHex(32)
	if err := writePrivate(filepath.Join(s.dir, "invite"), []byte(code)); err != nil {
		t.Fatal(err)
	}
	if do("state", "{}", "", "").Code != 401 {
		t.Fatal("anonymous access")
	}
	b := fmt.Sprintf("{\"key\":%q}", code)
	w := do("unlock", b, "", "")
	var opened struct{ Session string }
	if json.Unmarshal(w.Body.Bytes(), &opened) != nil || opened.Session == "" || do("unlock", b, "", "").Code != 401 {
		t.Fatal("one-use access link")
	}
	if do("state", "{}", opened.Session, "https://other.invalid").Code != 403 {
		t.Fatal("foreign origin accepted")
	}
	w = do("state", "{}", opened.Session, "")
	if w.Code != 200 || bytes.Contains(w.Body.Bytes(), []byte(s.data.Token)) || bytes.Contains(w.Body.Bytes(), []byte(s.data.Password)) {
		t.Fatal("private state")
	}
	do("lock", "{}", opened.Session, "")
	if do("state", "{}", opened.Session, "").Code != 401 {
		t.Fatal("locked session accepted")
	}
}

func TestFullStack(t *testing.T) {
	if os.Getenv("FUTO_SYNTHETIC_TEST") != "1" {
		t.Skip("requires isolated fixture and packaged helpers")
	}
	s := fixture(t)
	runJob(t, s, request{Action: "scan"})
	runJob(t, s, request{Action: "pair", Device: testID})
	runJob(t, s, request{Action: "login"})
	storage := s.storage
	s.storage = func(context.Context, state, func([]string) error) error {
		return errors.New("interrupted during setup")
	}
	create := request{Action: "create", Device: testID, Key: testKey, Confirm: testKey}
	if err := s.selectRepo(t.Context(), s.data, create); err == nil {
		t.Fatal("creation did not fail")
	}
	if len(s.data.Initializing) != 1 {
		t.Fatal("missing incomplete initialization")
	}
	pending, _ := s.data.Account.forDevice(testID)
	if pending.ID == "" || s.data.Password != "" {
		t.Fatal("unexpected setup state")
	}
	s.storage = storage
	if err := s.load(); err != nil {
		t.Fatal(err)
	}
	runJob(t, s, request{Action: "scan"})
	runJob(t, s, request{Action: "refresh"})
	if s.start(t.Context(), create, false) == nil {
		t.Fatal("duplicate creation allowed")
	}
	if err := s.selectRepo(t.Context(), s.data, request{Action: "open", Repo: pending.ID, Key: strings.Repeat("a", 64)}); err == nil {
		t.Fatal("initialized with the wrong key")
	}
	runJob(t, s, request{Action: "open", Repo: pending.ID, Key: testKey})
	if s.data.Account.Selected.ID != pending.ID || len(s.data.Initializing) != 0 {
		t.Fatal("did not finish original setup")
	}
	repo := s.data.Account.Selected.ID
	for i := 0; i < 2; i++ {
		runJob(t, s, request{Action: "backup", Device: testID, Repo: repo})
	}
	runJob(t, s, request{Action: "refresh"})
	if len(s.data.Snapshots) != 2 || s.data.History[0].Added >= s.data.History[1].Added || s.data.Snapshots[0].Summary.Total < 2<<20 || s.data.Snapshots[0].Summary.Added != s.data.History[0].Added {
		t.Fatal("missing increments")
	}
	id := s.data.Snapshots[0].ID
	runJob(t, s, request{Action: "export", Snapshot: id, Repo: repo})
	data, err := os.ReadFile(filepath.Join(s.exports, id, "MobileSync/Backup", testID, "ab", strings.Repeat("ab", 20)))
	if err != nil || !bytes.Equal(data, bytes.Repeat([]byte("data"), 512*1024)) {
		t.Fatal("restored bytes differ", err)
	}
	runJob(t, s, request{Action: "logout"})
	runJob(t, s, request{Action: "login"})
	runJob(t, s, request{Action: "open", Repo: repo, Key: testKey})
	if len(s.data.Snapshots) != 2 {
		t.Fatal("reopen")
	}
	t.Run("cancel releases repository lock", func(t *testing.T) { verifyCancellation(t, s) })
}

func TestJobOwnershipAndCancelledHistory(t *testing.T) {
	s := fixture(t)
	runJob(t, s, request{Action: "scan"})
	runJob(t, s, request{Action: "pair", Device: testID})
	s.data.Account.Selected = repository{ID: testRepo, Name: deviceRepositoryName("", testID)}
	s.data.Account.Repositories = []repository{s.data.Account.Selected}
	s.data.Token = "synthetic"
	s.data.Password = "synthetic"
	entered := make(chan struct{})
	s.storage = func(ctx context.Context, _ state, _ func([]string) error) error {
		close(entered)
		<-ctx.Done()
		return ctx.Err()
	}
	if err := s.start(t.Context(), request{Action: "backup", Device: testID, Repo: testRepo}, false); err != nil {
		t.Fatal(err)
	}
	<-entered
	if err := s.start(t.Context(), request{Action: "scan"}, false); err == nil {
		t.Fatal("second job accepted")
	}
	s.mu.Lock()
	jobID := s.active.ID
	s.sessions = map[string]time.Time{"test": time.Now().Add(time.Minute)}
	s.mu.Unlock()
	h := s.routes(t.Context())
	stop := func(id string) {
		req := httptest.NewRequest("POST", "http://localhost:8765/api/action", strings.NewReader(fmt.Sprintf("{\"action\":\"cancel\",\"job\":%q}", id)))
		req.Header.Set("Authorization", "Bearer test")
		req.Header.Set("X-Futo-Devices", "1")
		req.Header.Set("Content-Type", "application/json")
		h.ServeHTTP(httptest.NewRecorder(), req)
	}
	stop("previous")
	select {
	case <-s.done:
		t.Fatal("wrong job cancelled")
	case <-time.After(30 * time.Millisecond):
	}
	stop(jobID)
	select {
	case <-s.done:
	case <-time.After(2 * time.Second):
		t.Fatal("job did not stop")
	}
	if s.data.History[0].Status != "Cancelled" || s.data.Pending != nil || len(s.data.Snapshots) != 0 {
		t.Fatal("cancellation state")
	}
}

func TestExportDownload(t *testing.T) {
	s := fixture(t)
	id := randomHex(32)
	target := filepath.Join(s.exports, id, "MobileSync", "Backup", testID)
	if err := os.MkdirAll(target, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(target, "Manifest.db"), []byte("encrypted-fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	s.data.Snapshots = []snapshot{{ID: id}}
	s.sessions = map[string]time.Time{"valid": time.Now().Add(time.Hour), "expired": time.Now().Add(-time.Second)}
	download := func(token, snapshot string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", "http://localhost:8765/download", strings.NewReader("session="+token+"&snapshot="+snapshot))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		w := httptest.NewRecorder()
		s.routes(t.Context()).ServeHTTP(w, req)
		return w
	}
	if download("", id).Code != 403 || download("expired", id).Code != 403 || download("valid", "..").Code != 403 || download("valid", randomHex(32)).Code != 403 {
		t.Fatal("download was not scoped")
	}
	w := download("valid", id)
	z, err := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
	if err != nil || len(z.File) != 1 || z.File[0].Name != "MobileSync/Backup/"+testID+"/Manifest.db" {
		t.Fatal("zip layout", err)
	}
	f, err := z.File[0].Open()
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	b, err := io.ReadAll(f)
	if err != nil || string(b) != "encrypted-fixture" {
		t.Fatal("archive contents", err)
	}
}

func TestFailureDoesNotChangeSelectedRepository(t *testing.T) {
	s := fixture(t)
	s.data.Account = account{Selected: repository{ID: "original"}, Repositories: []repository{{ID: testRepo, Name: "FUTO Devices 01"}}}
	s.data.Password = "original"
	s.storage = func(context.Context, state, func([]string) error) error { return errors.New("cannot open") }
	if err := s.selectRepo(t.Context(), s.data, request{Action: "open", Repo: testRepo, Key: testKey}); err == nil {
		t.Fatal("failed repository accepted")
	}
	if s.data.Account.Selected.ID != "original" || s.data.Password != "original" {
		t.Fatal("changed active repository")
	}
}

func TestScheduledRunOnceAfterReconnection(t *testing.T) {
	s := fixture(t)
	runJob(t, s, request{Action: "scan"})
	runJob(t, s, request{Action: "pair", Device: testID})
	s.data.Token = "synthetic"
	s.data.Password = "synthetic"
	s.data.Account.Selected = repository{ID: testRepo, Name: deviceRepositoryName("", testID)}
	s.data.Account.Repositories = []repository{s.data.Account.Selected}
	runJob(t, s, request{Action: "schedule", Device: testID, Repo: testRepo, Time: "00:00"})
	s.storage = func(context.Context, state, func([]string) error) error { return errors.New("offline storage") }
	r := request{Action: "backup", Device: testID, Repo: testRepo}
	if err := s.start(t.Context(), r, true); err != nil {
		t.Fatal(err)
	}
	<-s.done
	if err := s.start(t.Context(), r, true); err == nil {
		t.Fatal("duplicate daily attempt")
	}
	if s.data.History[0].Status != "Failed" || !s.data.History[0].Scheduled {
		t.Fatal("missing scheduled failure")
	}
}

func TestStreamFailureAfterServiceWarning(t *testing.T) {
	for _, text := range []string{"device", "service unavailable\ndevice\n", "warning\r\nanother warning\r\ndevice"} {
		if code := streamFailureCode(text); code != "device" {
			t.Fatalf("unexpected device failure code %q", code)
		}
	}
}

func TestLocalSpaceFailureCoversCacheAndTemporaryStorage(t *testing.T) {
	message := streamFailure("local-space").Error()
	for _, hint := range []string{"data volume", "cache limit", "temporary storage"} {
		if !strings.Contains(message, hint) {
			t.Errorf("local-space error omits %q: %s", hint, message)
		}
	}
}
