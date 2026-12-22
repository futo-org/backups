package auth

import (
	"context"
	"crypto/ecdsa"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"hybridjwt"
	"speed-test/internal/httputil"
	"speed-test/internal/measure"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

const Audience = "speed-test"

// Well above any plan yucca-api sends; it bounds the memory one token can ask for.
const (
	maxStages      = 16
	maxConnections = 256
	maxDuration    = 5 * time.Minute
)

type Grant struct {
	User             string
	Test             string
	Direction        measure.Direction
	MaxBitsPerSecond int64
	Stages           []measure.Stage
}

type claims struct {
	jwt.RegisteredClaims
	Test             string            `json:"sid"`
	Direction        measure.Direction `json:"dir"`
	MaxBitsPerSecond int64             `json:"maxBitsPerSecond"`
	Stages           []measure.Stage   `json:"stages"`
}

// A nil key rejects every token signed with its algorithm.
type Keys struct {
	ES256  *ecdsa.PublicKey
	Hybrid *hybridjwt.PublicKey
}

func (k Keys) algorithms() []string {
	algs := []string{}
	if k.ES256 != nil {
		algs = append(algs, jwt.SigningMethodES256.Alg())
	}
	if k.Hybrid != nil {
		algs = append(algs, hybridjwt.Algorithm)
	}
	return algs
}

func (k Keys) keyFor(t *jwt.Token) (any, error) {
	switch t.Method {
	case jwt.SigningMethodES256:
		return k.ES256, nil
	case hybridjwt.SigningMethod:
		return k.Hybrid, nil
	}
	return nil, fmt.Errorf("unexpected signing method: %v", t.Header["alg"])
}

type contextKey struct{}

func NewContext(ctx context.Context, g Grant) context.Context {
	return context.WithValue(ctx, contextKey{}, g)
}

func FromContext(ctx context.Context) Grant {
	return ctx.Value(contextKey{}).(Grant)
}

var errInvalidToken = errors.New("invalid token")

// The audience pin is what keeps a restic token, minted by yucca-api with the same key, from running a test.
func Verify(token string, keys Keys) (Grant, error) {
	var c claims
	_, err := jwt.ParseWithClaims(token, &c, keys.keyFor,
		jwt.WithValidMethods(keys.algorithms()),
		jwt.WithAudience(Audience),
		jwt.WithExpirationRequired(),
	)
	if err != nil {
		return Grant{}, errInvalidToken
	}

	if !isUUID(c.Subject) || !isUUID(c.Test) || c.MaxBitsPerSecond <= 0 || !validStages(c.Stages) {
		return Grant{}, errInvalidToken
	}
	if c.Direction != measure.Upload && c.Direction != measure.Download {
		return Grant{}, errInvalidToken
	}

	return Grant{
		User:             c.Subject,
		Test:             c.Test,
		Direction:        c.Direction,
		MaxBitsPerSecond: c.MaxBitsPerSecond,
		Stages:           c.Stages,
	}, nil
}

func validStages(stages []measure.Stage) bool {
	if len(stages) == 0 || len(stages) > maxStages {
		return false
	}
	for _, stage := range stages {
		if stage.Connections < 1 || stage.Connections > maxConnections {
			return false
		}
		if stage.WarmupMs < 0 || stage.DurationMs <= stage.WarmupMs || stage.DurationMs > maxDuration.Milliseconds() {
			return false
		}
	}
	return measure.TotalDuration(stages) <= maxDuration
}

func BearerOf(r *http.Request) (string, bool) {
	bearer, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	return bearer, ok && bearer != ""
}

func Middleware(keys Keys) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			token, ok := BearerOf(r)
			if !ok {
				httputil.WriteError(w, r, http.StatusUnauthorized, "Expected Bearer token")
				return
			}

			grant, err := Verify(token, keys)
			if err != nil {
				httputil.WriteError(w, r, http.StatusUnauthorized, "Invalid token")
				return
			}

			next.ServeHTTP(w, r.WithContext(NewContext(r.Context(), grant)))
		})
	}
}

func RequireDirection(direction measure.Direction) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if FromContext(r.Context()).Direction != direction {
				httputil.WriteError(w, r, http.StatusForbidden, "This token is not for the "+string(direction)+" direction")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func isUUID(s string) bool {
	_, err := uuid.Parse(s)
	return err == nil
}
