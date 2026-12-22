package auth

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"hybridjwt"
	"speed-test/internal/measure"

	"github.com/golang-jwt/jwt/v5"
)

var testPrivateKey, _ = hybridjwt.GenerateKey()
var testKeys = Keys{Hybrid: testPrivateKey.Public()}

const (
	testUser = "00000000-0000-0000-0000-000000000001"
	testID   = "00000000-0000-0000-0000-000000000002"
)

func makeJWT(t *testing.T, key *hybridjwt.PrivateKey, claims jwt.MapClaims) string {
	t.Helper()
	signed, err := jwt.NewWithClaims(hybridjwt.SigningMethod, claims).SignedString(key)
	if err != nil {
		t.Fatalf("failed to sign JWT: %v", err)
	}
	return signed
}

func validClaims() jwt.MapClaims {
	return jwt.MapClaims{
		"aud":              Audience,
		"sub":              testUser,
		"sid":              testID,
		"dir":              "upload",
		"maxBitsPerSecond": 10_000_000_000,
		"stages":           []map[string]int{{"connections": 4, "durationMs": 6000, "warmupMs": 2000}},
		"exp":              jwt.NewNumericDate(time.Now().Add(time.Hour)),
	}
}

func TestVerifyValid(t *testing.T) {
	grant, err := Verify(makeJWT(t, testPrivateKey, validClaims()), testKeys)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	want := Grant{
		User:             testUser,
		Test:             testID,
		Direction:        measure.Upload,
		MaxBitsPerSecond: 10_000_000_000,
		Stages:           []measure.Stage{{Connections: 4, DurationMs: 6000, WarmupMs: 2000}},
	}
	if !reflect.DeepEqual(grant, want) {
		t.Errorf("got %+v, want %+v", grant, want)
	}
}

func withStage(connections, durationMs, warmupMs int) func(jwt.MapClaims) {
	return func(c jwt.MapClaims) {
		c["stages"] = []map[string]int{{"connections": connections, "durationMs": durationMs, "warmupMs": warmupMs}}
	}
}

func TestVerifyRejects(t *testing.T) {
	otherKey, _ := hybridjwt.GenerateKey()

	cases := map[string]func(jwt.MapClaims){
		"restic token audience":           func(c jwt.MapClaims) { delete(c, "aud") },
		"wrong audience":                  func(c jwt.MapClaims) { c["aud"] = "support-logs" },
		"missing exp":                     func(c jwt.MapClaims) { delete(c, "exp") },
		"expired":                         func(c jwt.MapClaims) { c["exp"] = jwt.NewNumericDate(time.Now().Add(-time.Minute)) },
		"missing sub":                     func(c jwt.MapClaims) { delete(c, "sub") },
		"sub not a uuid":                  func(c jwt.MapClaims) { c["sub"] = "someone" },
		"missing sid":                     func(c jwt.MapClaims) { delete(c, "sid") },
		"sid not a uuid":                  func(c jwt.MapClaims) { c["sid"] = "abc" },
		"missing direction":               func(c jwt.MapClaims) { delete(c, "dir") },
		"unknown direction":               func(c jwt.MapClaims) { c["dir"] = "sideways" },
		"missing speed limit":             func(c jwt.MapClaims) { delete(c, "maxBitsPerSecond") },
		"missing stages":                  func(c jwt.MapClaims) { delete(c, "stages") },
		"stage without connections":       withStage(0, 6000, 2000),
		"stage with too many connections": withStage(maxConnections+1, 6000, 2000),
		"stage that is all warm-up":       withStage(4, 2000, 2000),
		"negative warm-up":                withStage(4, 6000, -1),
		"stage that lasts too long":       withStage(4, 6_000_000, 2000),
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			claims := validClaims()
			mutate(claims)
			if _, err := Verify(makeJWT(t, testPrivateKey, claims), testKeys); err == nil {
				t.Fatal("expected rejection")
			}
		})
	}

	t.Run("wrong key", func(t *testing.T) {
		if _, err := Verify(makeJWT(t, otherKey, validClaims()), testKeys); err == nil {
			t.Fatal("expected rejection")
		}
	})

	t.Run("hmac token", func(t *testing.T) {
		signed, _ := jwt.NewWithClaims(jwt.SigningMethodHS256, validClaims()).SignedString([]byte("secret"))
		if _, err := Verify(signed, testKeys); err == nil {
			t.Fatal("expected rejection")
		}
	})
}

func TestMiddleware(t *testing.T) {
	handler := Middleware(testKeys)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if FromContext(r.Context()).Test != testID {
			t.Error("grant missing from context")
		}
		w.WriteHeader(http.StatusNoContent)
	}))

	cases := map[string]struct {
		header string
		want   int
	}{
		"bearer":  {"Bearer " + makeJWT(t, testPrivateKey, validClaims()), http.StatusNoContent},
		"missing": {"", http.StatusUnauthorized},
		"basic":   {"Basic abc", http.StatusUnauthorized},
		"garbage": {"Bearer nope", http.StatusUnauthorized},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/v1/start", nil)
			if tc.header != "" {
				req.Header.Set("Authorization", tc.header)
			}
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Errorf("got %d, want %d", rec.Code, tc.want)
			}
		})
	}
}

func TestVerifyAcceptsES256AlongsideHybrid(t *testing.T) {
	es256Key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	signed, err := jwt.NewWithClaims(jwt.SigningMethodES256, validClaims()).SignedString(es256Key)
	if err != nil {
		t.Fatal(err)
	}
	keys := Keys{ES256: &es256Key.PublicKey, Hybrid: testPrivateKey.Public()}

	if _, err := Verify(signed, keys); err != nil {
		t.Fatalf("ES256 token: %v", err)
	}
	if _, err := Verify(makeJWT(t, testPrivateKey, validClaims()), keys); err != nil {
		t.Fatalf("hybrid token: %v", err)
	}
	if _, err := Verify(signed, testKeys); err == nil {
		t.Fatal("ES256 token must be rejected without an ES256 key")
	}
	if _, err := Verify(makeJWT(t, testPrivateKey, validClaims()), Keys{ES256: &es256Key.PublicKey}); err == nil {
		t.Fatal("hybrid token must be rejected without a hybrid key")
	}
}

func TestRequireDirection(t *testing.T) {
	for direction, want := range map[measure.Direction]int{
		measure.Upload:   http.StatusNoContent,
		measure.Download: http.StatusForbidden,
	} {
		handler := Middleware(testKeys)(RequireDirection(direction)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusNoContent)
		})))
		req := httptest.NewRequest(http.MethodPost, "/v1/upload", nil)
		req.Header.Set("Authorization", "Bearer "+makeJWT(t, testPrivateKey, validClaims()))
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Errorf("an upload token on a %s route: got %d, want %d", direction, rec.Code, want)
		}
	}
}
