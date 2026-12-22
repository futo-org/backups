package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestTransferSettingsWithoutAccountChange(t *testing.T) {
	s := fixture(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	input, send := io.Pipe()
	defer input.Close()
	defer send.Close()
	go s.watchAccount(ctx, input, cancel)
	s.data.Token = "active"
	change := func(n int, limit int) transferOptions {
		t.Helper()
		options := transferOptions{Connections: n, PackSizeMiB: 16, Throttle: bandwidth{limit, "22:00-07:00"}}
		_, updated := s.limits.snapshot()
		if err := json.NewEncoder(send).Encode(hostSession{Limits: &options}); err != nil {
			t.Fatal(err)
		}
		select {
		case <-updated:
		case <-time.After(3 * time.Second):
			t.Fatal("update was not applied")
		}
		return options
	}
	first := change(2, 1024)
	start, signal := s.limits.snapshot()
	initial := start.streamEnvironment(nil)
	if start != first || !slices.Contains(start.proxyEnvironment(nil), "RESTIC_PROXY_THROTTLE_BYTES_PER_SEC=1024") || !slices.Contains(start.proxyEnvironment(nil), "RESTIC_PROXY_THROTTLE_QUIET_HOURS=22:00-07:00") {
		t.Fatal("proxy launched without host limits")
	}
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	defer writer.Close()
	stop := s.limits.monitor(writer, signal, cancel)
	defer stop()
	next := change(4, 2048)
	var msg struct {
		Type     string
		Throttle bandwidth
	}
	_ = reader.SetReadDeadline(time.Now().Add(3 * time.Second))
	if err := json.NewDecoder(reader).Decode(&msg); err != nil || msg.Type != "throttle" || msg.Throttle != next.Throttle {
		t.Fatal("live throttle update lost", err)
	}
	current, _ := s.limits.snapshot()
	if !slices.Contains(initial, "FUTO_UPLOAD_CONNECTIONS=2") || !slices.Contains(current.streamEnvironment(nil), "FUTO_UPLOAD_CONNECTIONS=4") || !slices.Contains(initial, "FUTO_PACK_SIZE_MIB=16") {
		t.Fatal("per-transfer settings lost")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.data.Token != "active" || s.switching {
		t.Fatal("settings update switched account")
	}
}

func TestInheritProxyTimezone(t *testing.T) {
	t.Setenv("TZ", "Europe/London")
	if !slices.Contains((transferOptions{}).proxyEnvironment(nil), "TZ=Europe/London") {
		t.Fatal("missing named timezone")
	}
	if err := os.Unsetenv("TZ"); err != nil {
		t.Fatal(err)
	}
	for _, v := range (transferOptions{}).proxyEnvironment(nil) {
		if strings.HasPrefix(v, "TZ=") {
			t.Fatal("unset timezone overridden")
		}
	}
}

func verifyCancellation(t *testing.T, s *server) {
	t.Helper()
	lifetime, finish := context.WithTimeout(t.Context(), 30*time.Second)
	defer finish()
	ctx, cancel := context.WithCancel(lifetime)
	defer cancel()
	err := s.storage(ctx, s.data, func(env []string) error {
		locked := func() (bool, error) {
			data, err := privateCommand(lifetime, env, "restic", "--no-lock", "--no-cache", "list", "locks").Output()
			return len(bytes.TrimSpace(data)) > 0, err
		}
		if held, err := locked(); err != nil || held {
			return fmt.Errorf("expected an unlocked repository before cancellation, held=%t err=%v", held, err)
		}
		helper := privateCommand(ctx, env, "restic", "--no-cache", "backup", "--stdin", "--stdin-filename", "pending")
		input, err := helper.StdinPipe()
		if err != nil {
			return err
		}
		if err = helper.Start(); err != nil {
			return err
		}
		defer input.Close()
		for {
			held, err := locked()
			if err != nil || lifetime.Err() != nil {
				cancel()
				_ = helper.Wait()
				return fmt.Errorf("waiting for restic lock: %v", err)
			}
			if held {
				break
			}
			time.Sleep(50 * time.Millisecond)
		}
		cancel()
		if err := helper.Wait(); err == nil {
			return fmt.Errorf("uncancelled backup")
		}
		if held, err := locked(); err != nil || held {
			return fmt.Errorf("expected cleanup via running proxy, held=%t err=%v", held, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
