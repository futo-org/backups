import { createPrivateKey, KeyObject, sign, verify } from 'node:crypto';
import { HYBRID_ALGORITHM, HybridPrivateKey, parseHybridPrivateJwk, signHybrid, verifyHybrid } from './hybrid.js';

const ES256 = 'ES256';

export type JwtDuration = string | number;

export interface JwtKeys {
  es256PrivateKey?: string | undefined;
  hybridPrivateKey?: string | undefined;
  expiresIn: JwtDuration;
}

export interface JwtSignOptions {
  audience?: string;
  subject?: string;
  expiresIn?: JwtDuration;
}

export interface JwtVerifyOptions {
  audience?: string;
  subject?: string;
}

export interface JwtClaims {
  iat: number;
  exp?: number;
  nbf?: number;
  aud?: string | string[];
  sub?: string;
}

export class JwtError extends Error {}

const SECONDS_PER_UNIT: Record<string, number> = {
  ms: 0.001,
  s: 1,
  m: 60,
  h: 60 * 60,
  d: 24 * 60 * 60,
  w: 7 * 24 * 60 * 60,
  y: 365.25 * 24 * 60 * 60,
};

const toSeconds = (duration: JwtDuration): number => {
  if (typeof duration === 'number') {
    return duration;
  }
  const match = /^(\d+)\s*(ms|s|m|h|d|w|y)$/i.exec(duration.trim());
  if (!match?.[1] || !match[2]) {
    throw new JwtError(`Invalid duration "${duration}"`);
  }
  return Math.floor(Number(match[1]) * (SECONDS_PER_UNIT[match[2].toLowerCase()] ?? Number.NaN));
};

const encodeSegment = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

const decodeSegment = (segment: string | undefined): Record<string, unknown> => {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(segment ?? '', 'base64url').toString('utf8'));
  } catch {
    throw new JwtError('Malformed token');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new JwtError('Malformed token');
  }
  return value as Record<string, unknown>;
};

const splitToken = (token: string) => {
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !/^[\w-]+$/.test(part))) {
    throw new JwtError('Malformed token');
  }
  const [header, payload, signature] = parts as [string, string, string];
  return { signingInput: `${header}.${payload}`, header, payload, signature: Buffer.from(signature, 'base64url') };
};

const loadEs256PrivateKey = (pem: string): KeyObject => {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new JwtError('ES256 key must be an ECDSA P-256 private key');
  }
  return key;
};

export class JwtRepository {
  private readonly es256?: KeyObject;
  private readonly hybrid?: HybridPrivateKey;
  private readonly expiresIn: JwtDuration;

  constructor({ es256PrivateKey, hybridPrivateKey, expiresIn }: JwtKeys) {
    if (es256PrivateKey) {
      this.es256 = loadEs256PrivateKey(es256PrivateKey);
    }
    if (hybridPrivateKey) {
      this.hybrid = parseHybridPrivateJwk(hybridPrivateKey);
    }
    this.expiresIn = expiresIn;
  }

  isConfigured(): boolean {
    return this.hybrid !== undefined || this.es256 !== undefined;
  }

  sign(payload: Record<string, unknown>, { audience, subject, expiresIn }: JwtSignOptions = {}): string {
    const iat = Math.floor(Date.now() / 1000);
    const claims = {
      ...payload,
      iat,
      exp: iat + toSeconds(expiresIn ?? this.expiresIn),
      ...(audience && { aud: audience }),
      ...(subject && { sub: subject }),
    };

    if (this.hybrid) {
      const signingInput = `${encodeSegment({ alg: HYBRID_ALGORITHM, typ: 'JWT' })}.${encodeSegment(claims)}`;
      return `${signingInput}.${signHybrid(signingInput, this.hybrid).toString('base64url')}`;
    }
    if (this.es256) {
      const signingInput = `${encodeSegment({ alg: ES256, typ: 'JWT' })}.${encodeSegment(claims)}`;
      const signature = sign('sha256', Buffer.from(signingInput), { key: this.es256, dsaEncoding: 'ieee-p1363' });
      return `${signingInput}.${signature.toString('base64url')}`;
    }
    throw new JwtError('No JWT signing key is configured');
  }

  verify<T extends object = Record<string, unknown>>(token: string, options: JwtVerifyOptions = {}): T & JwtClaims {
    const { signingInput, header, payload, signature } = splitToken(token);
    const { alg } = decodeSegment(header);

    if (!this.verifySignature(alg, signingInput, signature)) {
      throw new JwtError('Invalid signature');
    }

    const claims = decodeSegment(payload);
    this.validateClaims(claims, options);
    return claims as T & JwtClaims;
  }

  decode<T extends object = Record<string, unknown>>(token: string): T & JwtClaims {
    return decodeSegment(splitToken(token).payload) as T & JwtClaims;
  }

  private verifySignature(alg: unknown, signingInput: string, signature: Buffer): boolean {
    if (alg === HYBRID_ALGORITHM && this.hybrid) {
      return verifyHybrid(signingInput, signature, this.hybrid);
    }
    if (alg === ES256 && this.es256) {
      return verify('sha256', Buffer.from(signingInput), { key: this.es256, dsaEncoding: 'ieee-p1363' }, signature);
    }
    return false;
  }

  private validateClaims(claims: Record<string, unknown>, { audience, subject }: JwtVerifyOptions) {
    const now = Math.floor(Date.now() / 1000);
    const { exp, nbf, aud, sub } = claims;

    if (exp !== undefined && (typeof exp !== 'number' || now >= exp)) {
      throw new JwtError('Token expired');
    }
    if (nbf !== undefined && (typeof nbf !== 'number' || now < nbf)) {
      throw new JwtError('Token not yet valid');
    }
    if (audience !== undefined && !(aud === audience || (Array.isArray(aud) && aud.includes(audience)))) {
      throw new JwtError('Invalid audience');
    }
    if (subject !== undefined && sub !== subject) {
      throw new JwtError('Invalid subject');
    }
  }
}
