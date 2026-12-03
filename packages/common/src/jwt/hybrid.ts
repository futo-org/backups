import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  KeyObject,
  sign,
  verify,
} from 'node:crypto';
import { z } from 'zod';

export const HYBRID_ALGORITHM = 'ML-DSA-65-ES384';

const PREFIX = Buffer.from('CompositeAlgorithmSignatures2025');
const LABEL = Buffer.from('COMPSIG-MLDSA65-ECDSA-P384-SHA512');
const MLDSA_PUBLIC_KEY_BYTES = 1952;
const MLDSA_SIGNATURE_BYTES = 3309;
const MLDSA_SEED_BYTES = 32;
const EC_POINT_BYTES = 97;
const EC_SCALAR_BYTES = 48;
const MAX_ECDSA_SIGNATURE_BYTES = 104;
const EC_PRIVATE_KEY_PREFIX = Buffer.from('303e0201010430', 'hex');
const EC_PRIVATE_KEY_SUFFIX = Buffer.from('a00706052b81040022', 'hex');
const EC_PRIVATE_KEY_BYTES = EC_PRIVATE_KEY_PREFIX.length + EC_SCALAR_BYTES + EC_PRIVATE_KEY_SUFFIX.length;

export interface HybridPrivateKey {
  mldsa: KeyObject;
  ecdsa: KeyObject;
}

const base64url = (value: Buffer) => value.toString('base64url');

const strictBase64url = z
  .string()
  .min(1)
  .refine((value) => base64url(Buffer.from(value, 'base64url')) === value)
  .transform((value) => Buffer.from(value, 'base64url'));

const privateJwkSchema = z.object({
  kty: z.literal('AKP'),
  alg: z.literal(HYBRID_ALGORITHM),
  pub: strictBase64url.refine((bytes) => bytes.length === MLDSA_PUBLIC_KEY_BYTES + EC_POINT_BYTES),
  priv: strictBase64url.refine((bytes) => bytes.length === MLDSA_SEED_BYTES + EC_PRIVATE_KEY_BYTES),
});

const rawPublicKey = (key: KeyObject) => createPublicKey(key).export({ format: 'raw-public' });

export const parseHybridPrivateJwk = (json: string): HybridPrivateKey => {
  const { pub, priv } = privateJwkSchema.parse(JSON.parse(json));
  const ecPrivateKey = priv.subarray(MLDSA_SEED_BYTES);
  const dOffset = EC_PRIVATE_KEY_PREFIX.length;

  if (
    !ecPrivateKey.subarray(0, dOffset).equals(EC_PRIVATE_KEY_PREFIX) ||
    !ecPrivateKey.subarray(dOffset + EC_SCALAR_BYTES).equals(EC_PRIVATE_KEY_SUFFIX)
  ) {
    throw new Error(`Malformed ${HYBRID_ALGORITHM} private key`);
  }

  const key = {
    mldsa: createPrivateKey({
      key: priv.subarray(0, MLDSA_SEED_BYTES),
      format: 'raw-seed',
      asymmetricKeyType: 'ml-dsa-65',
    }),
    ecdsa: createPrivateKey({
      key: ecPrivateKey.subarray(dOffset, dOffset + EC_SCALAR_BYTES),
      format: 'raw-private',
      asymmetricKeyType: 'ec',
      namedCurve: 'P-384',
    }),
  };

  if (!Buffer.concat([rawPublicKey(key.mldsa), rawPublicKey(key.ecdsa)]).equals(pub)) {
    throw new Error(`${HYBRID_ALGORITHM} private key does not match its pub`);
  }
  return key;
};

export const generateHybridJwks = () => {
  const mldsa = generateKeyPairSync('ml-dsa-65');
  const ecdsa = generateKeyPairSync('ec', { namedCurve: 'P-384' });

  const pub = base64url(
    Buffer.concat([mldsa.publicKey.export({ format: 'raw-public' }), ecdsa.publicKey.export({ format: 'raw-public' })]),
  );
  const priv = base64url(
    Buffer.concat([
      mldsa.privateKey.export({ format: 'raw-seed' }),
      EC_PRIVATE_KEY_PREFIX,
      ecdsa.privateKey.export({ format: 'raw-private' }),
      EC_PRIVATE_KEY_SUFFIX,
    ]),
  );

  return {
    privateJwk: JSON.stringify({ kty: 'AKP', alg: HYBRID_ALGORITHM, pub, priv }),
    publicJwk: JSON.stringify({ kty: 'AKP', alg: HYBRID_ALGORITHM, pub }),
  };
};

const messageRepresentative = (signingInput: string) =>
  Buffer.concat([PREFIX, LABEL, Buffer.of(0), createHash('sha512').update(signingInput).digest()]);

export const signHybrid = (signingInput: string, key: HybridPrivateKey): Buffer => {
  const message = messageRepresentative(signingInput);
  return Buffer.concat([
    sign(null, message, { key: key.mldsa, context: LABEL }),
    sign('sha384', message, { key: key.ecdsa, dsaEncoding: 'der' }),
  ]);
};

export const verifyHybrid = (
  signingInput: string,
  signature: Buffer,
  key: { mldsa: KeyObject; ecdsa: KeyObject },
): boolean => {
  if (
    signature.length <= MLDSA_SIGNATURE_BYTES ||
    signature.length > MLDSA_SIGNATURE_BYTES + MAX_ECDSA_SIGNATURE_BYTES
  ) {
    return false;
  }
  const message = messageRepresentative(signingInput);
  return (
    verify(null, message, { key: key.mldsa, context: LABEL }, signature.subarray(0, MLDSA_SIGNATURE_BYTES)) &&
    verify('sha384', message, { key: key.ecdsa, dsaEncoding: 'der' }, signature.subarray(MLDSA_SIGNATURE_BYTES))
  );
};
