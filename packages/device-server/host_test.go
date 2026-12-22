package main

import (
	"context"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHostAccess(t *testing.T) {
	for _, tc := range []struct {
		mode   string
		host   string
		origin string
		code   int
	}{
		{"embedded", "127.0.0.1:8765", "", 200},
		{"embedded", "127.0.0.1:8765", "https://other.invalid", 403},
		{"embedded", "other.invalid:8765", "", 403},
		{"desktop", "127.0.0.1:8765", "", 401},
		{"standalone", "127.0.0.1:8765", "", 401},
	} {
		s := &server{embedded: tc.mode == "embedded", desktop: tc.mode == "desktop", dir: t.TempDir()}
		req := httptest.NewRequest("POST", "http://"+tc.host+"/api/state", strings.NewReader("{}"))
		req.Header.Set("Origin", tc.origin)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Futo-Devices", "1")
		w := httptest.NewRecorder()
		s.routes(context.Background()).ServeHTTP(w, req)
		if w.Code != tc.code {
			t.Errorf("unexpected %s response: %d", tc.mode, w.Code)
		}
		want := "frame-ancestors 'none'"
		if s.embedded {
			want = "frame-ancestors 'self'"
		}
		if !strings.Contains(w.Header().Get("Content-Security-Policy"), want) {
			t.Error("invalid frame policy")
		}
	}
}

func TestBundledListeners(t *testing.T) {
	dir, err := os.MkdirTemp("", "devices-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	if err := privateDirectory(dir); err != nil {
		t.Fatal(err)
	}
	for _, embedded := range []bool{true, false} {
		s := &server{dir: dir, embedded: embedded, desktop: !embedded}
		l, err := s.listen()
		if err != nil {
			t.Fatal(err)
		}
		defer l.Close()
		if embedded {
			if l.Addr().Network() != "unix" {
				t.Fatal("embedded mode opened TCP")
			}
		} else {
			port, err := os.ReadFile(filepath.Join(dir, "port"))
			if err != nil || l.Addr().String() != "127.0.0.1:"+string(port) {
				t.Fatal("desktop must bind loopback")
			}
		}
	}
	if err := os.Chmod(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if privateDirectory(dir) == nil {
		t.Fatal("must reject public directories")
	}
}

func TestPrivateTransferSettings(t *testing.T) {
	t.Setenv("FUTO_UPLOAD_CONNECTIONS", "2")
	t.Setenv("UNRELATED_SECRET", "example")
	explicit := privateCommand(t.Context(), []string{"FUTO_UPLOAD_CONNECTIONS=7"}, "device-stream")
	values := strings.Join(explicit.Env, "\n")
	if strings.Count(values, "FUTO_UPLOAD_CONNECTIONS=") != 1 || !strings.Contains(values, "FUTO_UPLOAD_CONNECTIONS=7") {
		t.Fatal("explicit launch limit not preserved")
	}
	cmd := privateCommand(context.Background(), nil, "device-stream")
	env := strings.Join(cmd.Env, "\n")
	if !strings.Contains(env, "FUTO_UPLOAD_CONNECTIONS=2") || strings.Contains(env, "UNRELATED_SECRET") {
		t.Error("unexpected helper environment")
	}
}
