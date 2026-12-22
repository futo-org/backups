package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestDeviceRouting(t *testing.T) {
	s := fixture(t)
	a := repository{"a", deviceRepositoryName("owner", testID)}
	b := repository{"b", deviceRepositoryName("owner", otherID)}
	if a.Name == b.Name || deviceRepositoryName("owner", testID) == deviceRepositoryName("other", testID) || a.Name != "FUTO Devices v1-5781b8d906f5d6fc2080a407d01fef75" {
		t.Fatal("invalid device binding", a.Name)
	}
	if deviceRepositoryName("owner", strings.ToUpper("abcd1234-1234567812345678")) != deviceRepositoryName("owner", "abcd1234-1234567812345678") {
		t.Fatal("case changed repository")
	}
	s.data.Token = "fake"
	s.data.Account = account{ID: "owner", Repositories: []repository{a, b}}
	s.data.remember(a, "one")
	s.data.remember(b, "two")
	for _, id := range []string{testID, otherID} {
		s.data.Devices[id] = device{ID: id, Paired: true, Name: "Same name", Transport: "usb", Encryption: 1}
	}
	for _, r := range []request{
		{Action: "create", Device: testID, Key: testKey, Confirm: testKey},
		{Action: "create", Key: testKey, Confirm: testKey},
		{Action: "schedule", Device: otherID, Repo: a.ID, Time: "12:30"},
		{Action: "backup", Device: testID, Repo: b.ID},
	} {
		if s.start(t.Context(), r, false) == nil {
			t.Fatal("accepted wrong or duplicate destination", r.Action)
		}
	}
	runJob(t, s, request{Action: "schedule", Device: testID, Repo: a.ID, Time: "00:00"})
	runJob(t, s, request{Action: "schedule", Device: otherID, Repo: b.ID, Time: "00:00"})
	if due(s.data, time.Now()) != testID {
		t.Fatal("browsing another repository paused a scheduled run")
	}
	s.managed, s.embedded = true, true
	for _, owner := range []string{"", "other"} {
		if s.start(t.Context(), request{Action: "backup", Device: testID, Repo: a.ID, hostOwner: owner}, false) == nil {
			t.Fatal("accepted an outdated host session")
		}
	}
	var routed state
	s.storage = func(_ context.Context, st state, _ func([]string) error) error { routed = st; return context.Canceled }
	if err := s.start(t.Context(), request{Action: "backup", Device: testID, Repo: a.ID}, true); err != nil {
		t.Fatal(err)
	}
	<-s.done
	if routed.Account.Selected.ID != a.ID || routed.Password != "one" || s.data.Account.Selected.ID != b.ID || due(s.data, time.Now()) != otherID {
		t.Fatal("job or recovery view used wrong destination")
	}
	again := &server{vault: s.vault, dir: s.dir}
	if err := again.load(); err != nil || again.data.Token != "" {
		t.Fatal("managed state persisted a session")
	}
	again.data.reconnect(s.data.Account, "new-session")
	if again.data.destination(testID) != a.ID || again.data.destination(otherID) != b.ID {
		t.Fatal("bindings lost on restart")
	}
	again.data.Account.Repositories = append(again.data.Account.Repositories, repository{"duplicate", a.Name})
	if again.data.destination(testID) != "" {
		t.Fatal("ambiguous repository accepted")
	}
}

func TestLegacyUploadOnly(t *testing.T) {
	s := fixture(t)
	legacy := repository{"old", prefix + "12345678"}
	current := repository{"fresh", deviceRepositoryName("owner", testID)}
	s.data.Token = "fake"
	s.data.Account = account{ID: "owner", Repositories: []repository{legacy, current}}
	s.data.remember(legacy, "old-password")
	s.data.remember(current, "new-password")
	s.data.Devices[testID] = device{ID: testID, Paired: true, Transport: "usb", Destination: legacy.ID, Schedule: "00:00"}
	if due(s.data, time.Now()) != "" || s.start(t.Context(), request{Action: "backup", Device: testID, Repo: legacy.ID}, false) == nil {
		t.Fatal("legacy destination accepted for new data")
	}
	e := event{Device: testID, Repository: legacy.ID, Cache: randomHex(16)}
	s.data.queue(e, false, time.Now().Add(-time.Hour))
	if s.data.nextUpload(time.Now()) != e.Cache {
		t.Fatal("old upload orphaned")
	}
}

func TestHostAccount(t *testing.T) {
	const token = "fixture-private-session"
	owner := "owner"
	cloudAPI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cookie, err := r.Cookie("yucca-access-token")
		if err != nil || cookie.Value != token {
			http.Error(w, "no session", 401)
			return
		}
		switch r.URL.Path {
		case "/api/auth":
			_ = json.NewEncoder(w).Encode(account{ID: owner, Email: "user@example.invalid"})
		case "/api/repository":
			_ = json.NewEncoder(w).Encode(account{Repositories: []repository{{"repo", deviceRepositoryName(owner, testID)}}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer cloudAPI.Close()
	s := fixture(t)
	s.managed = true
	auth := hostSession{Token: token, Owner: owner, Root: cloudAPI.URL + "/api"}
	if err := s.setHostSession(t.Context(), auth); err != nil {
		t.Fatal(err)
	}
	runJob(t, s, request{Action: "cache", Disabled: true})
	if s.data.Token != token || s.data.Account.ID != owner {
		t.Fatal("missing host sign-in")
	}
	for _, action := range []string{"login", "logout"} {
		if s.start(t.Context(), request{Action: action}, false) == nil {
			t.Fatal("allowed a second login flow")
		}
	}
	disk, err := os.ReadFile(filepath.Join(s.dir, "state.json"))
	response, _ := json.Marshal(s.status())
	if err != nil || strings.Contains(string(disk)+string(response), token) {
		t.Fatal("host credentials exposed")
	}
	s.data.remember(s.data.Account.Repositories[0], "stored")
	if err := s.setHostSession(t.Context(), hostSession{}); err != nil || s.data.Token != "" || s.data.destination(testID) != "" {
		t.Fatal("logout did not stop device backups")
	}
	auth.Owner = "wrong"
	if s.setHostSession(t.Context(), auth) == nil || s.data.Token != "" {
		t.Fatal("mismatched host user accepted")
	}
}

func TestManagedHistoryBelongsToHostAccount(t *testing.T) {
	s := fixture(t)
	s.embedded, s.managed = true, true
	a, b := repository{"a", deviceRepositoryName("A", testID)}, repository{"b", deviceRepositoryName("B", testID)}
	s.data.Devices[testID] = device{ID: testID, Schedule: "07:00", Destination: a.ID, LastRepo: a.ID}
	for _, r := range []repository{a, b} {
		e := event{Repository: r.ID, Device: testID, Cache: randomHex(16)}
		s.data.record(e)
		s.data.queue(e, false, time.Now())
	}
	for _, r := range []repository{a, b} {
		s.data.reconnect(account{ID: r.ID, Repositories: []repository{r}}, "fixture")
		view := s.status()
		uploads := view["uploads"].([]upload)
		history := view["history"].([]event)
		if len(uploads) != 1 || uploads[0].Repository != r.ID || len(history) != 1 || history[0].Repository != r.ID {
			t.Fatal("dashboard included a previous account")
		}
		if (view["devices"].([]device)[0].Schedule != "") != (r.ID == a.ID) {
			t.Fatal("schedule followed the wrong account")
		}
	}
	if err := s.setHostSession(t.Context(), hostSession{}); err != nil {
		t.Fatal(err)
	}
	view := s.status()
	if len(view["history"].([]event)) != 0 || len(view["uploads"].([]upload)) != 0 || len(s.data.Uploads) != 2 {
		t.Fatal("logout leaked or discarded cached uploads")
	}
}

func TestHostRetriesAndSignOutSupersedesLookup(t *testing.T) {
	var calls atomic.Int32
	blocked := make(chan struct{}, 1)
	canceled := make(chan struct{}, 1)
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/auth" {
			switch calls.Add(1) {
			case 1:
				http.Error(w, "offline", 503)
				return
			case 2:
				_ = json.NewEncoder(w).Encode(account{ID: "owner"})
				return
			default:
				blocked <- struct{}{}
				<-r.Context().Done()
				canceled <- struct{}{}
				return
			}
		}
		_ = json.NewEncoder(w).Encode(account{})
	}))
	defer api.Close()
	s := fixture(t)
	s.managed = true
	reader, writer := io.Pipe()
	defer reader.Close()
	defer writer.Close()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan struct{})
	go func() { defer close(done); s.watchAccount(ctx, reader, cancel) }()
	send := func(token string) {
		t.Helper()
		if err := json.NewEncoder(writer).Encode(hostSession{Owner: "owner", Token: token, Root: api.URL + "/api"}); err != nil {
			t.Fatal(err)
		}
	}
	send("first")
	wait := func(token string) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			s.mu.Lock()
			ok := !s.switching && s.data.Token == token && (token != "" || s.data.Account.ID == "")
			s.mu.Unlock()
			if ok {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("timed out waiting for session")
	}
	wait("first")
	send("second")
	select {
	case <-blocked:
	case <-time.After(5 * time.Second):
		t.Fatal("missing lookup")
	}
	send("")
	select {
	case <-canceled:
	case <-time.After(5 * time.Second):
		t.Fatal("lookup not canceled")
	}
	wait("")
	writer.Close()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("watcher not stopped")
	}
}
