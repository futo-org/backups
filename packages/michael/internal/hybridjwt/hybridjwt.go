// Package hybridjwt implements the ML-DSA-65-ES384 composite JWS algorithm
// (draft-ietf-jose-pq-composite-sigs, RFC 10073): a token is valid only if
// both its ML-DSA-65 and its ECDSA P-384 signatures verify.
package hybridjwt

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/mldsa"
	"crypto/rand"
	"crypto/sha512"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/golang-jwt/jwt/v5"
)

const Algorithm = "ML-DSA-65-ES384"

const (
	prefix       = "CompositeAlgorithmSignatures2025"
	label        = "COMPSIG-MLDSA65-ECDSA-P384-SHA512"
	ecPointSize  = 97
	maxECDSASize = 104
)

type PublicKey struct {
	mldsa *mldsa.PublicKey
	ecdsa *ecdsa.PublicKey
}

type PrivateKey struct {
	mldsa *mldsa.PrivateKey
	ecdsa *ecdsa.PrivateKey
}

func GenerateKey() (*PrivateKey, error) {
	mldsaKey, err := mldsa.GenerateKey(mldsa.MLDSA65())
	if err != nil {
		return nil, err
	}
	ecdsaKey, err := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	if err != nil {
		return nil, err
	}
	return &PrivateKey{mldsa: mldsaKey, ecdsa: ecdsaKey}, nil
}

func (k *PrivateKey) Public() *PublicKey {
	return &PublicKey{mldsa: k.mldsa.PublicKey(), ecdsa: &k.ecdsa.PublicKey}
}

type jwk struct {
	Kty string `json:"kty"`
	Alg string `json:"alg"`
	Pub string `json:"pub"`
}

func ParsePublicJWK(s string) (*PublicKey, error) {
	var key jwk
	if err := json.Unmarshal([]byte(s), &key); err != nil {
		return nil, fmt.Errorf("not a JWK: %w", err)
	}
	if key.Kty != "AKP" || key.Alg != Algorithm {
		return nil, fmt.Errorf("JWK must have kty AKP and alg %s", Algorithm)
	}
	pub, err := base64.RawURLEncoding.DecodeString(key.Pub)
	if err != nil {
		return nil, fmt.Errorf("JWK pub is not base64url: %w", err)
	}
	if len(pub) != mldsa.MLDSA65PublicKeySize+ecPointSize {
		return nil, fmt.Errorf("JWK pub must be %d bytes", mldsa.MLDSA65PublicKeySize+ecPointSize)
	}
	mldsaKey, err := mldsa.NewPublicKey(mldsa.MLDSA65(), pub[:mldsa.MLDSA65PublicKeySize])
	if err != nil {
		return nil, err
	}
	ecdsaKey, err := ecdsa.ParseUncompressedPublicKey(elliptic.P384(), pub[mldsa.MLDSA65PublicKeySize:])
	if err != nil {
		return nil, err
	}
	return &PublicKey{mldsa: mldsaKey, ecdsa: ecdsaKey}, nil
}

func (k *PublicKey) JWK() string {
	ecPoint, err := k.ecdsa.Bytes()
	if err != nil {
		panic(err)
	}
	pub := append(k.mldsa.Bytes(), ecPoint...)
	out, _ := json.Marshal(jwk{Kty: "AKP", Alg: Algorithm, Pub: base64.RawURLEncoding.EncodeToString(pub)})
	return string(out)
}

func messageRepresentative(signingString string) []byte {
	digest := sha512.Sum512([]byte(signingString))
	m := make([]byte, 0, len(prefix)+len(label)+1+len(digest))
	m = append(m, prefix...)
	m = append(m, label...)
	m = append(m, 0)
	return append(m, digest[:]...)
}

type signingMethod struct{}

var SigningMethod jwt.SigningMethod = signingMethod{}

func init() {
	jwt.RegisterSigningMethod(Algorithm, func() jwt.SigningMethod { return SigningMethod })
}

func (signingMethod) Alg() string {
	return Algorithm
}

func (signingMethod) Sign(signingString string, key any) ([]byte, error) {
	k, ok := key.(*PrivateKey)
	if !ok {
		return nil, jwt.ErrInvalidKeyType
	}
	m := messageRepresentative(signingString)
	mldsaSig, err := k.mldsa.Sign(nil, m, &mldsa.Options{Context: label})
	if err != nil {
		return nil, err
	}
	digest := sha512.Sum384(m)
	ecdsaSig, err := ecdsa.SignASN1(rand.Reader, k.ecdsa, digest[:])
	if err != nil {
		return nil, err
	}
	return append(mldsaSig, ecdsaSig...), nil
}

func (signingMethod) Verify(signingString string, sig []byte, key any) error {
	k, ok := key.(*PublicKey)
	if !ok {
		return jwt.ErrInvalidKeyType
	}
	if len(sig) <= mldsa.MLDSA65SignatureSize || len(sig) > mldsa.MLDSA65SignatureSize+maxECDSASize {
		return jwt.ErrSignatureInvalid
	}
	m := messageRepresentative(signingString)
	if err := mldsa.Verify(k.mldsa, m, sig[:mldsa.MLDSA65SignatureSize], &mldsa.Options{Context: label}); err != nil {
		return errors.Join(jwt.ErrSignatureInvalid, err)
	}
	digest := sha512.Sum384(m)
	if !ecdsa.VerifyASN1(k.ecdsa, digest[:], sig[mldsa.MLDSA65SignatureSize:]) {
		return jwt.ErrSignatureInvalid
	}
	return nil
}
