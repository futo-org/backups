package proxy

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

const (
	testEndpoint       = "laptop"
	testEndpointSecret = "endpoint-secret"
)

func hashOf(secret string) string {
	hash := sha256.Sum256([]byte(secret))
	return hex.EncodeToString(hash[:])
}

func newEndpointsProxy(t *testing.T, backendURL string, mints *atomic.Int64) (*Handler, *httptest.Server) {
	t.Helper()
	handler := New(newAPI(t, backendURL, http.StatusCreated, mints), "", false)
	server := httptest.NewServer(handler.Endpoints())
	t.Cleanup(server.Close)
	return handler, server
}

func TestEndpoints_EachCredentialReachesOnlyItsOwnRepository(t *testing.T) {
	const otherRepository = "7c9e6679-7425-40de-944b-e07fc1f90ae7"

	var seen backendRequest
	backend := newBackend(t, http.StatusOK, &seen)
	_, cl := newFakeAPI(t, backend.URL, map[string]string{"laptop": testRepository, "desktop": otherRepository})
	handler := New(cl, "", false)
	proxy := httptest.NewServer(handler.Endpoints())
	t.Cleanup(proxy.Close)
	handler.SetEndpoints(testToken, []Endpoint{
		{Name: "laptop", SecretHash: hashOf("laptop-secret"), RepositoryId: testRepository},
		{Name: "desktop", SecretHash: hashOf("desktop-secret"), RepositoryId: otherRepository},
	})

	cases := []struct {
		user       string
		secret     string
		repository string
	}{
		{user: "laptop", secret: "laptop-secret", repository: testRepository},
		{user: "desktop", secret: "desktop-secret", repository: otherRepository},
	}

	for _, tc := range cases {
		response := do(t, proxy, "/data/abc123", tc.user, tc.secret)

		if response.StatusCode != http.StatusOK {
			t.Fatalf("%s: expected 200, got %d", tc.user, response.StatusCode)
		}
		if seen.path != "/"+tc.repository+"/data/abc123" {
			t.Errorf("%s: expected its own repository path, got %s", tc.user, seen.path)
		}
		if seen.password == tc.secret || seen.password == testToken {
			t.Errorf("%s: expected the minted grant to be forwarded, not a client credential", tc.user)
		}
	}

	if response := do(t, proxy, "/config", "laptop", "desktop-secret"); response.StatusCode != http.StatusUnauthorized {
		t.Errorf("expected another endpoint's secret to be rejected, got %d", response.StatusCode)
	}
}

func TestEndpoints_RejectsBadCredentials(t *testing.T) {
	cases := []struct {
		name   string
		user   string
		secret string
	}{
		{name: "wrong secret", user: testEndpoint, secret: "guess"},
		{name: "unknown endpoint", user: "desktop", secret: testEndpointSecret},
		{name: "session token", user: testRepository, secret: testToken},
		{name: "no credential", user: "", secret: ""},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var mints atomic.Int64
			handler, proxy := newEndpointsProxy(t, "http://unused.example", &mints)
			handler.SetEndpoints(testToken, []Endpoint{{Name: testEndpoint, SecretHash: hashOf(testEndpointSecret), RepositoryId: testRepository}})

			request, err := http.NewRequest(http.MethodGet, proxy.URL+"/config", nil)
			if err != nil {
				t.Fatalf("new request: %v", err)
			}
			if tc.user != "" || tc.secret != "" {
				request.SetBasicAuth(tc.user, tc.secret)
			}

			response, err := proxy.Client().Do(request)
			if err != nil {
				t.Fatalf("do request: %v", err)
			}
			defer response.Body.Close()

			if response.StatusCode != http.StatusUnauthorized {
				t.Errorf("expected 401, got %d", response.StatusCode)
			}
			if got := response.Header.Get("WWW-Authenticate"); got != `Basic realm="restic"` {
				t.Errorf("expected a basic-auth challenge, got %q", got)
			}
			if mints.Load() != 0 {
				t.Errorf("expected no mint for a rejected credential, got %d", mints.Load())
			}
		})
	}
}

func TestEndpoints_RejectsEverythingUntilConfigured(t *testing.T) {
	_, proxy := newEndpointsProxy(t, "http://unused.example", nil)

	response := do(t, proxy, "/config", testEndpoint, testEndpointSecret)

	if response.StatusCode != http.StatusUnauthorized {
		t.Errorf("expected 401, got %d", response.StatusCode)
	}
}

func TestEndpoints_RejectsEverythingWithoutASession(t *testing.T) {
	handler, proxy := newEndpointsProxy(t, "http://unused.example", nil)
	handler.SetEndpoints("", []Endpoint{{Name: testEndpoint, SecretHash: hashOf(testEndpointSecret), RepositoryId: testRepository}})

	response := do(t, proxy, "/config", testEndpoint, testEndpointSecret)

	if response.StatusCode != http.StatusUnauthorized {
		t.Errorf("expected 401, got %d", response.StatusCode)
	}
}

func TestEndpoints_UpdateRevokesRemovedEndpoints(t *testing.T) {
	backend := newBackend(t, http.StatusOK, nil)
	handler, proxy := newEndpointsProxy(t, backend.URL, nil)
	handler.SetEndpoints(testToken, []Endpoint{{Name: testEndpoint, SecretHash: hashOf(testEndpointSecret), RepositoryId: testRepository}})

	if response := do(t, proxy, "/config", testEndpoint, testEndpointSecret); response.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 before revoking, got %d", response.StatusCode)
	}

	handler.SetEndpoints(testToken, nil)

	if response := do(t, proxy, "/config", testEndpoint, testEndpointSecret); response.StatusCode != http.StatusUnauthorized {
		t.Errorf("expected 401 after revoking, got %d", response.StatusCode)
	}
}

func TestEndpoints_IgnoresUnusableEntries(t *testing.T) {
	backend := newBackend(t, http.StatusOK, nil)
	handler, proxy := newEndpointsProxy(t, backend.URL, nil)
	handler.SetEndpoints(testToken, []Endpoint{
		{Name: "bad-hash", SecretHash: "not-hex", RepositoryId: testRepository},
		{Name: "short-hash", SecretHash: "abcd", RepositoryId: testRepository},
		{Name: "no-repository", SecretHash: hashOf(testEndpointSecret)},
		{Name: testEndpoint, SecretHash: hashOf(testEndpointSecret), RepositoryId: testRepository},
	})

	for _, name := range []string{"bad-hash", "short-hash", "no-repository"} {
		if response := do(t, proxy, "/config", name, testEndpointSecret); response.StatusCode != http.StatusUnauthorized {
			t.Errorf("%s: expected 401, got %d", name, response.StatusCode)
		}
	}

	if response := do(t, proxy, "/config", testEndpoint, testEndpointSecret); response.StatusCode != http.StatusOK {
		t.Errorf("expected the usable endpoint to still work, got %d", response.StatusCode)
	}
}

func TestEndpoints_MainListenerKeepsSessionTokenAuth(t *testing.T) {
	backend := newBackend(t, http.StatusOK, nil)
	handler, _ := newEndpointsProxy(t, backend.URL, nil)
	handler.SetEndpoints(testToken, []Endpoint{{Name: testEndpoint, SecretHash: hashOf(testEndpointSecret), RepositoryId: testRepository}})
	main := httptest.NewServer(handler)
	t.Cleanup(main.Close)

	if response := do(t, main, "/config", testRepository, testToken); response.StatusCode != http.StatusOK {
		t.Errorf("expected session-token auth on the main listener, got %d", response.StatusCode)
	}
	if response := do(t, main, "/config", testEndpoint, testEndpointSecret); response.StatusCode == http.StatusOK {
		t.Error("expected endpoint credentials to be meaningless on the main listener")
	}
}
