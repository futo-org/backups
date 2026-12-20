package auth

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"prometheus-exporter/internal/store"
)

const (
	tokenPrefix      = "fbt_"
	maxCachedTokens  = 10_000
	lastUsedInterval = 5 * time.Minute
)

var (
	RequiredScopes = []string{"metrics:read", "metrics:write"}

	ErrMissingToken = errors.New("missing API token")
	ErrInvalidToken = errors.New("invalid API token")
	ErrExpiredToken = errors.New("API token has expired")
	ErrMissingScope = errors.New("API token is missing the 'metrics:read' scope")
)

type TokenStore interface {
	TokenByHash(ctx context.Context, hash string) (*store.Token, error)
	TouchToken(ctx context.Context, id string, ip *string, at time.Time) error
}

type cachedToken struct {
	token    store.Token
	cachedAt time.Time
}

type Authenticator struct {
	store TokenStore
	ttl   time.Duration
	now   func() time.Time

	mu    sync.Mutex
	cache map[string]*cachedToken
}

func NewAuthenticator(tokens TokenStore, ttl time.Duration) *Authenticator {
	return &Authenticator{store: tokens, ttl: ttl, now: time.Now, cache: map[string]*cachedToken{}}
}

func BearerToken(header string) string {
	scheme, token, ok := strings.Cut(header, " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") {
		return ""
	}
	return strings.TrimSpace(token)
}

func ClientIP(r *http.Request) *string {
	if forwarded := r.Header.Get("X-Forwarded-For"); forwarded != "" {
		hops := strings.Split(forwarded, ",")
		if peer := strings.TrimSpace(hops[len(hops)-1]); peer != "" {
			return &peer
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil || host == "" {
		return nil
	}
	return &host
}

func (a *Authenticator) Authenticate(ctx context.Context, secret string, ip *string) (string, error) {
	if secret == "" {
		return "", ErrMissingToken
	}
	if !strings.HasPrefix(secret, tokenPrefix) {
		return "", ErrInvalidToken
	}

	sum := sha256.Sum256([]byte(secret))
	hash := hex.EncodeToString(sum[:])

	token, err := a.lookup(ctx, hash)
	if err != nil {
		return "", err
	}
	if token == nil {
		return "", ErrInvalidToken
	}

	now := a.now()
	if token.ExpiresAt != nil && !token.ExpiresAt.After(now) {
		a.forget(hash)
		return "", ErrExpiredToken
	}
	if !slices.ContainsFunc(token.Scopes, func(scope string) bool { return slices.Contains(RequiredScopes, scope) }) {
		return "", ErrMissingScope
	}

	if err := a.recordUse(ctx, hash, token, ip, now); err != nil {
		return "", err
	}
	return token.UserID, nil
}

func (a *Authenticator) lookup(ctx context.Context, hash string) (*store.Token, error) {
	a.mu.Lock()
	entry, ok := a.cache[hash]
	if ok && a.now().Sub(entry.cachedAt) < a.ttl {
		token := entry.token
		a.mu.Unlock()
		return &token, nil
	}
	a.mu.Unlock()

	token, err := a.store.TokenByHash(ctx, hash)
	if err != nil || token == nil {
		return token, err
	}

	a.mu.Lock()
	defer a.mu.Unlock()
	if len(a.cache) >= maxCachedTokens {
		a.evictExpiredLocked()
	}
	if len(a.cache) < maxCachedTokens {
		a.cache[hash] = &cachedToken{token: *token, cachedAt: a.now()}
	}
	return token, nil
}

func (a *Authenticator) recordUse(ctx context.Context, hash string, token *store.Token, ip *string, now time.Time) error {
	stale := token.LastUsedAt == nil || now.Sub(*token.LastUsedAt) > lastUsedInterval
	if !stale && (ip == nil || (token.LastUsedIP != nil && *ip == *token.LastUsedIP)) {
		return nil
	}

	if err := a.store.TouchToken(ctx, token.ID, ip, now); err != nil {
		return err
	}

	a.mu.Lock()
	defer a.mu.Unlock()
	if entry, ok := a.cache[hash]; ok {
		entry.token.LastUsedAt = &now
		entry.token.LastUsedIP = ip
	}
	return nil
}

func (a *Authenticator) forget(hash string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.cache, hash)
}

func (a *Authenticator) evictExpiredLocked() {
	now := a.now()
	for hash, entry := range a.cache {
		if now.Sub(entry.cachedAt) >= a.ttl {
			delete(a.cache, hash)
		}
	}
}
