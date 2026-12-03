package hybridjwt

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/golang-jwt/jwt/v5"
)

type draftVector struct {
	JWK json.RawMessage `json:"jwk"`
	JWS string          `json:"jws"`
}

func loadDraftVector(t *testing.T) (*PublicKey, string, []byte) {
	t.Helper()
	raw, err := os.ReadFile("testdata/draft-ietf-jose-pq-composite-sigs-07.json")
	if err != nil {
		t.Fatal(err)
	}
	var v draftVector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	key, err := ParsePublicJWK(string(v.JWK))
	if err != nil {
		t.Fatalf("ParsePublicJWK: %v", err)
	}
	dot := strings.LastIndex(v.JWS, ".")
	sig, err := base64.RawURLEncoding.DecodeString(v.JWS[dot+1:])
	if err != nil {
		t.Fatal(err)
	}
	return key, v.JWS[:dot], sig
}

func TestVerifiesDraftVector(t *testing.T) {
	key, signingString, sig := loadDraftVector(t)
	if err := SigningMethod.Verify(signingString, sig, key); err != nil {
		t.Fatalf("draft test vector must verify: %v", err)
	}
}

func TestRejectsTamperedSignatures(t *testing.T) {
	key, signingString, sig := loadDraftVector(t)
	flip := func(i int) []byte {
		out := append([]byte(nil), sig...)
		out[i] ^= 0x01
		return out
	}
	cases := map[string][]byte{
		"ML-DSA half flipped":  flip(10),
		"ECDSA half flipped":   flip(len(sig) - 1),
		"ECDSA half stripped":  sig[:3309],
		"ML-DSA half stripped": sig[3309:],
		"trailing byte":        append(append([]byte(nil), sig...), 0),
		"empty":                nil,
		"ECDSA half truncated": sig[:len(sig)-1],
	}
	for name, tampered := range cases {
		t.Run(name, func(t *testing.T) {
			if err := SigningMethod.Verify(signingString, tampered, key); !errors.Is(err, jwt.ErrSignatureInvalid) {
				t.Fatalf("expected ErrSignatureInvalid, got %v", err)
			}
		})
	}
	if err := SigningMethod.Verify(signingString+"x", sig, key); err == nil {
		t.Fatal("signature must not verify over a different signing input")
	}
}

func TestSignVerifyRoundTrip(t *testing.T) {
	priv, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	signed, err := jwt.NewWithClaims(SigningMethod, jwt.MapClaims{"sub": "someone"}).SignedString(priv)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := jwt.Parse(signed, func(*jwt.Token) (any, error) { return priv.Public(), nil },
		jwt.WithValidMethods([]string{Algorithm}))
	if err != nil {
		t.Fatalf("round trip: %v", err)
	}
	if sub, _ := parsed.Claims.GetSubject(); sub != "someone" {
		t.Fatalf("sub = %q", sub)
	}

	other, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := jwt.Parse(signed, func(*jwt.Token) (any, error) { return other.Public(), nil }); err == nil {
		t.Fatal("token must not verify under another key")
	}
}

func TestRejectsKeysOfTheWrongType(t *testing.T) {
	ecKey, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if _, err := SigningMethod.Sign("a.b", ecKey); !errors.Is(err, jwt.ErrInvalidKeyType) {
		t.Fatalf("Sign with ECDSA key: %v", err)
	}
	if err := SigningMethod.Verify("a.b", make([]byte, 3380), &ecKey.PublicKey); !errors.Is(err, jwt.ErrInvalidKeyType) {
		t.Fatalf("Verify with ECDSA key: %v", err)
	}
}

func TestJWKRoundTrip(t *testing.T) {
	priv, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := ParsePublicJWK(priv.Public().JWK())
	if err != nil {
		t.Fatal(err)
	}
	if !parsed.mldsa.Equal(priv.mldsa.PublicKey()) || !parsed.ecdsa.Equal(&priv.ecdsa.PublicKey) {
		t.Fatal("JWK round trip changed the key")
	}
}

func TestParsePublicJWKRejectsMalformedKeys(t *testing.T) {
	priv, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	var valid jwk
	if err := json.Unmarshal([]byte(priv.Public().JWK()), &valid); err != nil {
		t.Fatal(err)
	}
	pub, _ := base64.RawURLEncoding.DecodeString(valid.Pub)
	offCurve := append([]byte(nil), pub...)
	offCurve[len(offCurve)-1] ^= 0x01

	encode := func(k jwk) string {
		out, _ := json.Marshal(k)
		return string(out)
	}
	cases := map[string]string{
		"not json":        "-----BEGIN PUBLIC KEY-----",
		"wrong kty":       encode(jwk{Kty: "EC", Alg: Algorithm, Pub: valid.Pub}),
		"wrong alg":       encode(jwk{Kty: "AKP", Alg: "ML-DSA-65", Pub: valid.Pub}),
		"short pub":       encode(jwk{Kty: "AKP", Alg: Algorithm, Pub: base64.RawURLEncoding.EncodeToString(pub[:len(pub)-1])}),
		"padded pub":      encode(jwk{Kty: "AKP", Alg: Algorithm, Pub: valid.Pub + "="}),
		"point off curve": encode(jwk{Kty: "AKP", Alg: Algorithm, Pub: base64.RawURLEncoding.EncodeToString(offCurve)}),
	}
	for name, input := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := ParsePublicJWK(input); err == nil {
				t.Fatal("expected an error")
			}
		})
	}
}
