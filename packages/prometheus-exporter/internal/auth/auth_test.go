package auth

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http/httptest"
	"testing"
	"time"

	"prometheus-exporter/internal/store"
)

const secret = "fbt_0123456789abcdef"

type fakeStore struct {
	tokens  map[string]store.Token
	lookups int
	touches []string
}

func (f *fakeStore) TokenByHash(_ context.Context, hash string) (*store.Token, error) {
	f.lookups++
	token, ok := f.tokens[hash]
	if !ok {
		return nil, nil
	}
	return &token, nil
}

func (f *fakeStore) TouchToken(_ context.Context, id string, ip *string, at time.Time) error {
	label := id
	if ip != nil {
		label += "@" + *ip
	}
	f.touches = append(f.touches, label)
	for hash, token := range f.tokens {
		if token.ID == id {
			token.LastUsedAt = &at
			token.LastUsedIP = ip
			f.tokens[hash] = token
		}
	}
	return nil
}

func hashOf(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func newFixture(token store.Token) (*Authenticator, *fakeStore, *time.Time) {
	fake := &fakeStore{tokens: map[string]store.Token{hashOf(secret): token}}
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	a := NewAuthenticator(fake, 30*time.Second)
	a.now = func() time.Time { return now }
	return a, fake, &now
}

func ptr[T any](value T) *T { return &value }

func TestAuthenticateAcceptsMetricsScopes(t *testing.T) {
	for _, scope := range []string{"metrics:read", "metrics:write"} {
		a, _, _ := newFixture(store.Token{ID: "t", UserID: "u", Scopes: []string{scope}})
		userID, err := a.Authenticate(context.Background(), secret, nil)
		if err != nil || userID != "u" {
			t.Errorf("%s: got %q, %v", scope, userID, err)
		}
	}
}

func TestAuthenticateRejects(t *testing.T) {
	past := time.Date(2026, 12, 19, 0, 0, 0, 0, time.UTC)
	cases := []struct {
		name   string
		secret string
		token  store.Token
		want   error
	}{
		{"no token", "", store.Token{Scopes: []string{"metrics:read"}}, ErrMissingToken},
		{"not an API token", "session-cookie", store.Token{Scopes: []string{"metrics:read"}}, ErrInvalidToken},
		{"unknown token", "fbt_unknown", store.Token{Scopes: []string{"metrics:read"}}, ErrInvalidToken},
		{"expired", secret, store.Token{Scopes: []string{"metrics:read"}, ExpiresAt: &past}, ErrExpiredToken},
		{"other scope", secret, store.Token{Scopes: []string{"repositories:read"}}, ErrMissingScope},
	}
	for _, c := range cases {
		a, _, _ := newFixture(c.token)
		if _, err := a.Authenticate(context.Background(), c.secret, nil); !errors.Is(err, c.want) {
			t.Errorf("%s: got %v, want %v", c.name, err, c.want)
		}
	}
}

func TestAuthenticateCachesForTheTTL(t *testing.T) {
	a, fake, now := newFixture(store.Token{ID: "t", UserID: "u", Scopes: []string{"metrics:read"}, LastUsedAt: ptr(time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC))})

	for range 3 {
		if _, err := a.Authenticate(context.Background(), secret, nil); err != nil {
			t.Fatal(err)
		}
	}
	if fake.lookups != 1 {
		t.Errorf("looked up %d times within the TTL, want 1", fake.lookups)
	}

	*now = now.Add(31 * time.Second)
	if _, err := a.Authenticate(context.Background(), secret, nil); err != nil {
		t.Fatal(err)
	}
	if fake.lookups != 2 {
		t.Errorf("looked up %d times after the TTL, want 2", fake.lookups)
	}
}

func TestAuthenticateRevocationTakesEffectAfterTheTTL(t *testing.T) {
	a, fake, now := newFixture(store.Token{ID: "t", UserID: "u", Scopes: []string{"metrics:read"}})
	if _, err := a.Authenticate(context.Background(), secret, nil); err != nil {
		t.Fatal(err)
	}

	delete(fake.tokens, hashOf(secret))
	*now = now.Add(31 * time.Second)
	if _, err := a.Authenticate(context.Background(), secret, nil); !errors.Is(err, ErrInvalidToken) {
		t.Errorf("got %v after revocation, want %v", err, ErrInvalidToken)
	}
}

func TestAuthenticateRecordsUseWhenStaleOrFromANewIP(t *testing.T) {
	a, fake, now := newFixture(store.Token{ID: "t", UserID: "u", Scopes: []string{"metrics:read"}})
	ip := ptr("10.0.0.1")

	authenticate := func(ip *string) {
		t.Helper()
		if _, err := a.Authenticate(context.Background(), secret, ip); err != nil {
			t.Fatal(err)
		}
	}

	authenticate(ip)
	authenticate(ip)
	*now = now.Add(time.Minute)
	authenticate(ip)
	authenticate(ptr("10.0.0.2"))
	*now = now.Add(6 * time.Minute)
	authenticate(ptr("10.0.0.2"))

	want := []string{"t@10.0.0.1", "t@10.0.0.2", "t@10.0.0.2"}
	if len(fake.touches) != len(want) {
		t.Fatalf("touches = %v, want %v", fake.touches, want)
	}
	for i := range want {
		if fake.touches[i] != want[i] {
			t.Errorf("touch %d = %s, want %s", i, fake.touches[i], want[i])
		}
	}
}

func TestBearerToken(t *testing.T) {
	cases := map[string]string{
		"Bearer fbt_abc":  "fbt_abc",
		"bearer  fbt_abc": "fbt_abc",
		"Basic dXNlcg==":  "",
		"fbt_abc":         "",
		"":                "",
	}
	for header, want := range cases {
		if got := BearerToken(header); got != want {
			t.Errorf("%q: got %q, want %q", header, got, want)
		}
	}
}

func TestClientIPPrefersTheGatewayPeer(t *testing.T) {
	r := httptest.NewRequest("GET", "/", nil)
	r.RemoteAddr = "10.1.1.1:5555"
	if got := ClientIP(r); got == nil || *got != "10.1.1.1" {
		t.Errorf("without X-Forwarded-For: got %v", got)
	}

	r.Header.Set("X-Forwarded-For", "1.2.3.4, 203.0.113.7")
	if got := ClientIP(r); got == nil || *got != "203.0.113.7" {
		t.Errorf("with X-Forwarded-For: got %v", got)
	}
}
