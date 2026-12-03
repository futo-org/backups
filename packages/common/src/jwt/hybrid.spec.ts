import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateHybridJwks, HYBRID_ALGORITHM, parseHybridPrivateJwk, signHybrid, verifyHybrid } from './hybrid.js';

const draftVector = JSON.parse(
  readFileSync(
    new URL('../../../hybridjwt/testdata/draft-ietf-jose-pq-composite-sigs-07.json', import.meta.url),
    'utf8',
  ),
) as { jwk: { pub: string }; jws: string };

const draftPublicKey = () => {
  const pub = Buffer.from(draftVector.jwk.pub, 'base64url');
  return {
    mldsa: createPublicKey({ key: pub.subarray(0, 1952), format: 'raw-public', asymmetricKeyType: 'ml-dsa-65' }),
    ecdsa: createPublicKey({
      key: pub.subarray(1952),
      format: 'raw-public',
      asymmetricKeyType: 'ec',
      namedCurve: 'P-384',
    }),
  };
};

const draftToken = () => {
  const dot = draftVector.jws.lastIndexOf('.');
  return {
    signingInput: draftVector.jws.slice(0, dot),
    signature: Buffer.from(draftVector.jws.slice(dot + 1), 'base64url'),
  };
};

const valid = () => JSON.parse(generateHybridJwks().privateJwk) as Record<string, string>;

const flipByte = (buffer: Buffer, index: number) => {
  const copy = Buffer.from(buffer);
  copy[index] = (copy[index] ?? 0) ^ 0x01;
  return copy;
};

const withPriv = (mutate: (priv: Buffer) => Buffer) => {
  const jwk = valid();
  return JSON.stringify({ ...jwk, priv: mutate(Buffer.from(jwk.priv ?? '', 'base64url')).toString('base64url') });
};

describe('hybrid signatures', () => {
  it('should verify the draft-ietf-jose-pq-composite-sigs test vector', () => {
    const { signingInput, signature } = draftToken();
    expect(verifyHybrid(signingInput, signature, draftPublicKey())).toBe(true);
  });

  it.each([
    ['ML-DSA half flipped', (signature: Buffer) => flipByte(signature, 10)],
    ['ECDSA half flipped', (signature: Buffer) => flipByte(signature, signature.length - 1)],
    ['ECDSA half stripped', (signature: Buffer) => signature.subarray(0, 3309)],
    ['ML-DSA half stripped', (signature: Buffer) => signature.subarray(3309)],
    ['trailing byte', (signature: Buffer) => Buffer.concat([signature, Buffer.of(0)])],
    ['empty', () => Buffer.alloc(0)],
  ])('should reject the draft vector with its signature %s', (_, tamper) => {
    const { signingInput, signature } = draftToken();
    expect(verifyHybrid(signingInput, tamper(signature), draftPublicKey())).toBe(false);
  });

  it('should reject a signature over a different signing input', () => {
    const { signingInput, signature } = draftToken();
    expect(verifyHybrid(`${signingInput}x`, signature, draftPublicKey())).toBe(false);
  });

  it('should round-trip a generated key', () => {
    const { privateJwk, publicJwk } = generateHybridJwks();
    const key = parseHybridPrivateJwk(privateJwk);
    const signature = signHybrid('header.payload', key);

    expect(JSON.parse(publicJwk)).toEqual({ kty: 'AKP', alg: HYBRID_ALGORITHM, pub: JSON.parse(privateJwk).pub });
    expect(verifyHybrid('header.payload', signature, key)).toBe(true);
    expect(verifyHybrid('header.payload', signature, parseHybridPrivateJwk(generateHybridJwks().privateJwk))).toBe(
      false,
    );
  });

  describe('parseHybridPrivateJwk', () => {
    it.each([
      ['a PEM key', () => '-----BEGIN PRIVATE KEY-----'],
      ['the wrong alg', () => JSON.stringify({ ...valid(), alg: 'ML-DSA-65' })],
      ['the wrong kty', () => JSON.stringify({ ...valid(), kty: 'EC' })],
      ['no private part', () => JSON.stringify({ ...valid(), priv: undefined })],
      ['a padded pub', () => JSON.stringify({ ...valid(), pub: `${valid().pub}=` })],
      ['a pub from another key', () => JSON.stringify({ ...valid(), pub: valid().pub })],
      ['a truncated priv', () => withPriv((priv) => priv.subarray(1))],
      ['a corrupted EC key prefix', () => withPriv((priv) => flipByte(priv, 33))],
      ['a corrupted EC curve OID', () => withPriv((priv) => flipByte(priv, priv.length - 1))],
    ])('should reject %s', (_, input) => {
      expect(() => parseHybridPrivateJwk(input())).toThrow();
    });
  });
});
