import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateHybridJwks, HYBRID_ALGORITHM } from './hybrid.js';
import { JwtRepository } from './jwt.repository.js';

const es256 = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

const header = (token: string) => JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString());

const resign = (token: string, claims: object) => {
  const [encodedHeader] = token.split('.');
  return `${encodedHeader}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${token.split('.')[2]}`;
};

describe(JwtRepository.name, () => {
  const hybrid = generateHybridJwks().privateJwk;

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should sign hybrid tokens', () => {
    const sut = new JwtRepository({ hybridPrivateKey: hybrid, expiresIn: '1d' });
    const token = sut.sign({ user: 'someone' }, { audience: 'restic', subject: 'user-id' });

    expect(header(token)).toEqual({ alg: HYBRID_ALGORITHM, typ: 'JWT' });
    expect(sut.verify(token, { audience: 'restic', subject: 'user-id' })).toMatchObject({
      user: 'someone',
      aud: 'restic',
      sub: 'user-id',
    });
  });

  it('should reject ES256 tokens', () => {
    const sut = new JwtRepository({ hybridPrivateKey: hybrid, expiresIn: '1d' });
    const signingInput = `${encode({ alg: 'ES256', typ: 'JWT' })}.${encode({ user: 'someone' })}`;
    const signature = sign('sha256', Buffer.from(signingInput), { key: es256, dsaEncoding: 'ieee-p1363' });

    expect(() => sut.verify(`${signingInput}.${signature.toString('base64url')}`)).toThrow('Invalid signature');
  });

  it('should reject unsigned and symmetric tokens', () => {
    const sut = new JwtRepository({ hybridPrivateKey: hybrid, expiresIn: '1d' });
    const payload = encode({ user: 'someone' });

    expect(() => sut.verify(`${encode({ alg: 'none' })}.${payload}.`)).toThrow();
    expect(() => sut.verify(`${encode({ alg: 'HS256' })}.${payload}.c2lnbmF0dXJl`)).toThrow('Invalid signature');
  });

  it('should reject an ES256 signature under a hybrid header', () => {
    const sut = new JwtRepository({ hybridPrivateKey: hybrid, expiresIn: '1d' });
    const [encodedHeader, payload] = sut.sign({}).split('.');
    const signature = sign('sha256', Buffer.from(`${encodedHeader}.${payload}`), {
      key: es256,
      dsaEncoding: 'ieee-p1363',
    });

    expect(() => sut.verify(`${encodedHeader}.${payload}.${signature.toString('base64url')}`)).toThrow(
      'Invalid signature',
    );
  });

  it('should reject a token whose payload was changed', () => {
    const sut = new JwtRepository({ hybridPrivateKey: hybrid, expiresIn: '1d' });
    const token = sut.sign({ writeOnce: true });

    expect(() => sut.verify(resign(token, { ...sut.decode(token), writeOnce: false }))).toThrow('Invalid signature');
  });

  it('should reject expired tokens', () => {
    const sut = new JwtRepository({ hybridPrivateKey: hybrid, expiresIn: '60s' });
    const token = sut.sign({});

    vi.useFakeTimers({ now: Date.now() + 61_000 });
    expect(() => sut.verify(token)).toThrow('Token expired');
  });

  it('should reject the wrong audience or subject', () => {
    const sut = new JwtRepository({ hybridPrivateKey: hybrid, expiresIn: '1d' });
    const token = sut.sign({}, { audience: 'restic', subject: 'user-id' });

    expect(() => sut.verify(token, { audience: 'support-logs' })).toThrow('Invalid audience');
    expect(() => sut.verify(sut.sign({}), { audience: 'restic' })).toThrow('Invalid audience');
    expect(() => sut.verify(token, { subject: 'someone-else' })).toThrow('Invalid subject');
  });

  it.each(['', 'a.b', 'a.b.c.d', '!!.@@.##'])('should reject the malformed token "%s"', (token) => {
    const sut = new JwtRepository({ hybridPrivateKey: hybrid, expiresIn: '1d' });
    expect(() => sut.verify(token)).toThrow();
  });

  it.each([
    ['1d', 86_400],
    ['24h', 86_400],
    ['30m', 1800],
    ['60s', 60],
    [3600, 3600],
  ])('should expire tokens after %s', (expiresIn, seconds) => {
    const sut = new JwtRepository({ hybridPrivateKey: hybrid, expiresIn });
    const { iat, exp } = sut.decode(sut.sign({}));
    expect((exp ?? 0) - iat).toBe(seconds);
  });

  it('should let a sign call override the default lifetime', () => {
    const sut = new JwtRepository({ hybridPrivateKey: hybrid, expiresIn: '1d' });
    const { iat, exp } = sut.decode(sut.sign({}, { expiresIn: '60s' }));
    expect((exp ?? 0) - iat).toBe(60);
  });

  it('should refuse to sign without a key', () => {
    const sut = new JwtRepository({ expiresIn: '1d' });
    expect(sut.isConfigured()).toBe(false);
    expect(() => sut.sign({})).toThrow('No JWT signing key is configured');
  });
});
