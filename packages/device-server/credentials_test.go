package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStoredCredentials(t *testing.T) {
	keys := filepath.Join(t.TempDir(), "keys")
	vault, err := credentialStore(keys)
	if err != nil {
		t.Fatal(err)
	}
	s := &server{dir: t.TempDir(), vault: vault}
	path := filepath.Join(s.dir, "state.json")
	if err := writePrivate(path, []byte(`{"Account":{"ID":"owner","Selected":{"ID":"pad"}},"Token":"test-token","Password":"test-pad","Unlocked":{"phone":"test-phone"}}`)); err != nil {
		t.Fatal(err)
	}
	if err := s.load(); err != nil {
		t.Fatal(err)
	}
	check := func() {
		t.Helper()
		disk, err := os.ReadFile(path)
		if err != nil || strings.Contains(string(disk), "test-") || !strings.Contains(string(disk), `"Credentials"`) {
			t.Fatal("credentials not protected", err)
		}
	}
	check()
	if err := s.change(func(st *state) { st.CacheDisabled = true }); err != nil {
		t.Fatal(err)
	}
	check()
	again, err := credentialStore(keys)
	if err != nil {
		t.Fatal(err)
	}
	restart := &server{dir: s.dir, vault: again}
	if err := restart.load(); err != nil || restart.data.Token != "test-token" || restart.data.Password != "test-pad" || restart.data.Unlocked["phone"] != "test-phone" {
		t.Fatal("restart lost credentials", err)
	}
	other, err := credentialStore(filepath.Join(t.TempDir(), "keys"))
	if err != nil {
		t.Fatal(err)
	}
	if (&server{dir: s.dir, vault: other}).load() == nil {
		t.Fatal("unrelated store accepted")
	}
	info, err := os.Stat(filepath.Join(keys, "credentials.key"))
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("private key permissions", err)
	}
}

func TestHostSignOutWaitsForRefresh(t *testing.T) {
	s := fixture(t)
	s.managed = true
	ctx, cancel := context.WithCancel(t.Context())
	s.active = &job{Action: "refresh"}
	done := make(chan struct{})
	s.done, s.cancel = done, cancel
	go func() {
		<-ctx.Done()
		s.mu.Lock()
		s.data.reconnect(account{ID: "old"}, "previous")
		s.active = nil
		s.mu.Unlock()
		close(done)
	}()
	if err := s.setHostSession(t.Context(), hostSession{}); err != nil || s.data.Token != "" || s.data.Account.ID != "" {
		t.Fatal("refresh restored the old session", err)
	}
}

func TestEmbeddedCredentialStore(t *testing.T) {
	root := t.TempDir()
	user := filepath.Join(root, "config")
	t.Setenv("XDG_CONFIG_HOME", user)
	t.Setenv("FUTO_DEVICE_KEY_DIR", "")
	s := &server{embedded: true, managed: true, dir: filepath.Join(root, "data")}
	if _, err := s.openCredentialStore(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(user, "futo-backups", "device-keys", "credentials.key")); err != nil {
		t.Fatal(err)
	}
	volume := filepath.Join(root, "volume")
	t.Setenv("FUTO_DEVICE_KEY_DIR", volume)
	if _, err := s.openCredentialStore(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(volume, "credentials.key")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(s.dir); !os.IsNotExist(err) {
		t.Fatal("key stored in the backup data directory")
	}
}

func TestSharedCredentialStoreFirstLaunch(t *testing.T) {
	root := t.TempDir()
	t.Setenv("FUTO_DEVICE_KEY_DIR", filepath.Join(root, "keys"))
	start := make(chan struct{})
	servers := make([]*server, 12)
	results := make(chan error, len(servers))
	for i := range servers {
		s := &server{dir: t.TempDir(), embedded: true, managed: true}
		servers[i] = s
		go func() {
			<-start
			vault, err := s.openCredentialStore()
			if err == nil {
				s.vault = vault
				err = s.saveState(state{Password: "fixture"})
			}
			results <- err
		}()
	}
	close(start)
	for range servers {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	for _, s := range servers {
		vault, err := s.openCredentialStore()
		if err != nil {
			t.Fatal(err)
		}
		s.vault = vault
		if err := s.load(); err != nil || s.data.Password != "fixture" {
			t.Fatal("shared key replaced", err)
		}
	}
}
