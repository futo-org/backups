package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCacheDefaultsAndLowSpace(t *testing.T) {
	t.Setenv("FUTO_CACHE_RESERVE_BYTES", "")
	s := fixture(t)
	info := s.cacheStatus(s.data)
	if !info.Enabled || info.Reserve != 5<<30 || info.Free <= 0 {
		t.Fatal(info)
	}
	t.Setenv("FUTO_CACHE_RESERVE_BYTES", "9223372036854775807")
	if id := s.prepareCache(s.data); id != "" {
		t.Fatal("caching below reserve")
	}
	t.Setenv("FUTO_CACHE_RESERVE_BYTES", "0")
	if id := s.prepareCache(s.data); id == "" {
		t.Fatal("did not cache")
	}
	runJob(t, s, request{Action: "cache", Disabled: true})
	restarted := &server{vault: s.vault, dir: s.dir}
	if err := restarted.load(); err != nil || restarted.prepareCache(restarted.data) != "" {
		t.Fatal("opt-out lost", err)
	}
}

func TestInterruptedCacheIsNeverPublished(t *testing.T) {
	t.Setenv("FUTO_CACHE_RESERVE_BYTES", "0")
	s := fixture(t)
	id := s.prepareCache(s.data)
	if err := s.change(func(n *state) { n.Pending = &event{Cache: id, Device: testID, Repository: testRepo} }); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(s.cachePath(id), "partial"), []byte("partial"), 0600); err != nil {
		t.Fatal(err)
	}
	restarted := &server{vault: s.vault, dir: s.dir}
	if err := restarted.load(); err != nil || len(restarted.data.Uploads) != 0 || restarted.data.History[0].Status != "Interrupted" {
		t.Fatal("incomplete capture reused", err)
	}
	if _, err := os.Stat(s.cachePath(id)); !os.IsNotExist(err) {
		t.Fatal("incomplete cache left on disk")
	}
}

func TestUploadBackoffAndPause(t *testing.T) {
	st := state{Token: "token", Password: "password", Account: account{Selected: repository{ID: testRepo}}}
	now := time.Now()
	e := event{Cache: randomHex(16), Repository: testRepo, Device: testID}
	for i := 0; i < 12; i++ {
		st.queue(e, false, now)
		next := now.Add(min(time.Hour, time.Minute<<i))
		if len(st.Uploads) != 1 || st.nextUpload(next.Add(-time.Second)) != "" || st.nextUpload(next) != e.Cache {
			t.Fatal("incorrect retry", i)
		}
	}
	st.queue(e, true, now)
	if st.nextUpload(now.Add(24*time.Hour)) != "" {
		t.Fatal("ignored pause")
	}
	st.queue(e, false, now)
	st.Account.Selected.ID = "other"
	if st.nextUpload(now.Add(24*time.Hour)) != "" {
		t.Fatal("wrong repository")
	}
}

func TestRecoverWithoutDevice(t *testing.T) {
	if os.Getenv("FUTO_SYNTHETIC_TEST") != "1" {
		t.Skip("requires isolated fixture and packaged helpers")
	}
	t.Setenv("FUTO_CACHE_RESERVE_BYTES", "0")
	s := fixture(t)
	runJob(t, s, request{Action: "scan"})
	runJob(t, s, request{Action: "pair", Device: testID})
	s.data.Token = "fixture-owner-cache"
	runJob(t, s, request{Action: "refresh"})
	runJob(t, s, request{Action: "create", Device: testID, Key: testKey, Confirm: testKey})
	repo := s.data.Account.Selected.ID
	calls := 0
	var beforeQueue []byte
	s.storage = func(ctx context.Context, st state, fn func([]string) error) error {
		calls++
		if calls == 1 {
			return s.cloud.withProxy(ctx, st, fn)
		}
		beforeQueue, _ = os.ReadFile(filepath.Join(s.dir, "state.json"))
		return errors.New("offline")
	}
	backup := request{Action: "backup", Device: testID, Repo: repo}
	runJob(t, s, backup)
	if calls != 2 || len(s.data.Uploads) != 1 || len(s.data.Snapshots) != 0 || len(s.data.History) != 0 {
		t.Fatal("lost or falsely published backup", calls)
	}
	u := s.data.Uploads[0]
	if u.Cached == 0 || u.Spilled || u.Bytes < 2<<20 || s.data.nextUpload(time.Now()) != "" {
		t.Fatal("cache missing or not backing off")
	}
	if s.start(t.Context(), backup, false) == nil || s.start(t.Context(), request{Action: "forget", Device: testID}, false) == nil {
		t.Fatal("pending upload overwritten")
	}
	restarted := &server{vault: s.vault, dir: s.dir}
	if err := restarted.load(); err != nil || len(restarted.data.Uploads) != 1 || restarted.data.Uploads[0].Cache != u.Cache {
		t.Fatal("retry lost on restart", err)
	}
	if err := writePrivate(filepath.Join(s.dir, "state.json"), beforeQueue); err != nil {
		t.Fatal(err)
	}
	restarted = &server{vault: s.vault, dir: s.dir, exports: s.exports, cloud: s.cloud, storage: s.cloud.withProxy}
	if err := restarted.load(); err != nil || restarted.data.nextUpload(time.Now()) != u.Cache || restarted.data.Devices[testID].Transport != "" {
		t.Fatal("unfinished handoff lost", err)
	}
	resume := request{Action: "upload", Repo: repo, Job: u.Cache}
	if err := restarted.start(t.Context(), request{Action: "upload", Repo: "different", Job: u.Cache}, false); err == nil {
		t.Fatal("wrong destination accepted")
	}
	runJob(t, restarted, request{Action: "cache", Disabled: true})
	if err := restarted.start(t.Context(), resume, true); err != nil {
		t.Fatal(err)
	}
	<-restarted.done
	if len(restarted.data.Uploads) != 0 || len(restarted.data.Snapshots) != 1 || restarted.data.Snapshots[0].ID != u.Snapshot || restarted.data.History[0].Status != "Completed" {
		t.Fatal("upload failed", restarted.warning)
	}
	if _, err := os.Stat(s.cachePath(u.Cache)); !os.IsNotExist(err) {
		t.Fatal("cache still present")
	}
	if err := restarted.start(t.Context(), resume, false); err == nil {
		t.Fatal("duplicated upload")
	}
	runJob(t, restarted, request{Action: "export", Snapshot: u.Snapshot, Repo: repo})
	data, err := os.ReadFile(filepath.Join(s.exports, u.Snapshot, "MobileSync/Backup", testID, "ab", strings.Repeat("ab", 20)))
	if err != nil || !bytes.Equal(data, bytes.Repeat([]byte("data"), 512*1024)) {
		t.Fatal("restored bytes differ", err)
	}
}

func TestPausePersistsAndKeepsSavedCapture(t *testing.T) {
	t.Setenv("FUTO_CACHE_RESERVE_BYTES", "0")
	s := fixture(t)
	id := s.prepareCache(s.data)
	marker := filepath.Join(s.cachePath(id), "ready.json")
	if err := writePrivate(marker, []byte(`{"Snapshot":"`+strings.Repeat("a", 64)+`","Bytes":24,"Cached":17}`)); err != nil {
		t.Fatal(err)
	}
	if err := s.change(func(n *state) {
		n.Account.Selected.ID = testRepo
		n.Token, n.Password = "test", "test"
		n.Devices[testID] = device{ID: testID, Paired: true}
		n.queue(event{Cache: id, Repository: testRepo, Device: testID, Transport: "usb"}, false, time.Time{})
	}); err != nil {
		t.Fatal(err)
	}
	started := make(chan struct{})
	s.storage = func(ctx context.Context, _ state, _ func([]string) error) error {
		close(started)
		<-ctx.Done()
		return ctx.Err()
	}
	if err := s.start(t.Context(), request{Action: "upload", Repo: testRepo, Job: id}, true); err != nil {
		t.Fatal(err)
	}
	<-started
	s.mu.Lock()
	s.active.UserCancelled = true
	s.cancel()
	s.mu.Unlock()
	<-s.done
	next := &server{vault: s.vault, dir: s.dir}
	if err := next.load(); err != nil || len(next.data.Uploads) != 1 || !next.data.Uploads[0].Paused || next.data.nextUpload(time.Now().Add(24*time.Hour)) != "" {
		t.Fatal("upload did not stay paused", err)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatal(err)
	}
}

func TestQueuedCloudProgressSurvivesPauseAndRestart(t *testing.T) {
	t.Setenv("FUTO_CACHE_RESERVE_BYTES", "0")
	s := fixture(t)
	id := s.prepareCache(s.data)
	marker := filepath.Join(s.cachePath(id), "ready.json")
	if err := writePrivate(marker, []byte(`{"Snapshot":"`+strings.Repeat("e", 64)+`","Bytes":30,"Cached":20,"Uploaded":12,"Spilled":true,"Streamed":5}`)); err != nil {
		t.Fatal(err)
	}
	e := event{Cache: id, Device: testID, Repository: testRepo}
	if ok, err := s.readReady(&e); err != nil || !ok || e.Uploaded != 12 || e.Streamed != 5 || e.Cached != 20 {
		t.Fatal("capture totals", err, e)
	}
	s.active = &job{Uploaded: 19, Streamed: 5, UserCancelled: true}
	s.finishBackup(e, device{ID: testID}, "Cancelled", receipt{}, context.Canceled, true)
	restarted := &server{vault: s.vault, dir: s.dir}
	if err := restarted.load(); err != nil || len(restarted.data.Uploads) != 1 {
		t.Fatal("missing paused capture", err)
	}
	queued := restarted.data.Uploads[0]
	if ok, err := restarted.readReady(&queued.event); err != nil || !ok || !queued.Paused || queued.Uploaded != 19 || queued.Streamed != 5 {
		t.Fatal("lost saved progress", err, queued)
	}
}
