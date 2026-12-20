package handlers

import (
	"compress/gzip"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"prometheus-exporter/internal/auth"
	"prometheus-exporter/internal/store"
)

type fakeAuth struct{}

func (fakeAuth) Authenticate(_ context.Context, secret string, _ *string) (string, error) {
	switch secret {
	case "fbt_good":
		return "user-1", nil
	case "fbt_noscope":
		return "", auth.ErrMissingScope
	case "fbt_broken":
		return "", errors.New("database down")
	case "":
		return "", auth.ErrMissingToken
	default:
		return "", auth.ErrInvalidToken
	}
}

type fakeData struct {
	userID string
	stall  bool
}

func (f *fakeData) Repositories(ctx context.Context, userID string) ([]store.Repository, error) {
	f.userID = userID
	if f.stall {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	return []store.Repository{{ID: "r1", Name: "Photos", ConnectionID: "c1"}}, nil
}

func (f *fakeData) Connections(context.Context, string) ([]store.Connection, error) {
	return []store.Connection{{ID: "c1", Name: "Immich", Type: "immich", RepositoryCount: 1}}, nil
}

func newServer() (*Server, *fakeData) {
	data := &fakeData{}
	return &Server{Auth: fakeAuth{}, Data: data, Statuses: []string{"complete"}, ScrapeTimeout: time.Second}, data
}

func scrape(t *testing.T, s *Server, header http.Header) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, ScrapePath, nil)
	for k, v := range header {
		r.Header[k] = v
	}
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	return w
}

func TestScrapeServesTheTokenOwnersMetrics(t *testing.T) {
	s, data := newServer()
	w := scrape(t, s, http.Header{"Authorization": {"Bearer fbt_good"}})

	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
	if got := w.Header().Get("Content-Type"); got != "text/plain; version=0.0.4; charset=utf-8" {
		t.Errorf("content type %q", got)
	}
	if data.userID != "user-1" {
		t.Errorf("queried user %q", data.userID)
	}
	if !strings.Contains(w.Body.String(), `futo_backups_repository_info{repository_id="r1",repository="Photos",connection_id="c1"`) {
		t.Errorf("body missing repository:\n%s", w.Body)
	}
}

func TestScrapeCompressesForPrometheus(t *testing.T) {
	s, _ := newServer()
	w := scrape(t, s, http.Header{"Authorization": {"Bearer fbt_good"}, "Accept-Encoding": {"gzip"}})

	if w.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("not compressed: %v", w.Header())
	}
	reader, err := gzip.NewReader(w.Body)
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(body), "futo_backups_connection_repositories") {
		t.Errorf("decompressed body missing metrics:\n%s", body)
	}
}

func TestScrapeRejections(t *testing.T) {
	cases := []struct {
		header string
		want   int
	}{
		{"", http.StatusUnauthorized},
		{"Bearer fbt_unknown", http.StatusUnauthorized},
		{"Bearer fbt_noscope", http.StatusForbidden},
		{"Bearer fbt_broken", http.StatusInternalServerError},
	}
	for _, c := range cases {
		s, data := newServer()
		w := scrape(t, s, http.Header{"Authorization": {c.header}})
		if w.Code != c.want {
			t.Errorf("%q: status %d, want %d", c.header, w.Code, c.want)
		}
		if data.userID != "" {
			t.Errorf("%q: queried data for %q", c.header, data.userID)
		}
	}
}

func TestScrapeGivesUpOnAStalledDatabase(t *testing.T) {
	s, data := newServer()
	data.stall = true
	s.ScrapeTimeout = 20 * time.Millisecond

	done := make(chan *httptest.ResponseRecorder)
	go func() { done <- scrape(t, s, http.Header{"Authorization": {"Bearer fbt_good"}}) }()

	select {
	case w := <-done:
		if w.Code != http.StatusServiceUnavailable {
			t.Errorf("status %d, want %d", w.Code, http.StatusServiceUnavailable)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the scrape outlived its deadline")
	}
}

func TestUnauthorizedAsksForABearerToken(t *testing.T) {
	s, _ := newServer()
	w := scrape(t, s, nil)
	if !strings.HasPrefix(w.Header().Get("WWW-Authenticate"), "Bearer") {
		t.Errorf("WWW-Authenticate %q", w.Header().Get("WWW-Authenticate"))
	}
}

func TestReadinessFailsWhileDraining(t *testing.T) {
	s, _ := newServer()
	ready := func() int {
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, readyPath, nil))
		return w.Code
	}

	if got := ready(); got != http.StatusOK {
		t.Errorf("ready before drain: %d", got)
	}
	s.BeginDrain()
	if got := ready(); got != http.StatusServiceUnavailable {
		t.Errorf("ready while draining: %d", got)
	}
}
