package headers

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestWrap_SetsHeadersOnEveryRequest(t *testing.T) {
	var received http.Header
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		received = r.Header.Clone()
	}))
	defer server.Close()

	client := http.Client{Transport: Wrap(http.DefaultTransport, map[string]string{"x-host-app": "immich", "x-host-version": "2.4.0"})}
	request, err := http.NewRequest(http.MethodGet, server.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Authorization", "Bearer token")

	response, err := client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()

	if got := received.Get("X-Host-App"); got != "immich" {
		t.Errorf("expected x-host-app immich, got %q", got)
	}
	if got := received.Get("X-Host-Version"); got != "2.4.0" {
		t.Errorf("expected x-host-version 2.4.0, got %q", got)
	}
	if got := received.Get("Authorization"); got != "Bearer token" {
		t.Errorf("expected the request's own headers to survive, got %q", got)
	}
	if request.Header.Get("X-Host-App") != "" {
		t.Error("expected the caller's request to stay unmodified")
	}
}

func TestWrap_ReturnsBaseWithoutHeaders(t *testing.T) {
	if Wrap(http.DefaultTransport, nil) != http.DefaultTransport {
		t.Error("expected the base transport when there are no headers")
	}
}
