import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { fromPackages, outcome, writeFixture } from './support.mjs';

const { JwtRepository, generateHybridJwks } = await fromPackages('common/dist/jwt/index.js');

const NOW = 1_798_459_872_987;
let now = NOW;
Date.now = () => now;

const ecKey = (namedCurve = 'P-256') => generateKeyPairSync('ec', { namedCurve }).privateKey;
const pem = (key, type = 'pkcs8', options = {}) => key.export({ type, format: 'pem', ...options });
const base64url = (value) => Buffer.from(value).toString('base64url');

const es256 = ecKey();
const [pkcs8, sec1] = [pem(es256), pem(es256, 'sec1')];
const hybrid = generateHybridJwks().privateJwk;
const jwk = JSON.parse(hybrid);
const keys = { es256: pkcs8, hybrid };

const padded = (length) => {
  const bytes = Buffer.concat([es256.export({ type: 'pkcs8', format: 'der' }), Buffer.alloc(length)]);
  return `-----BEGIN PRIVATE KEY-----\n${bytes.toString('base64')}\n-----END PRIVATE KEY-----\n`;
};
const pemVariants = [
  pkcs8, sec1, '', `text\n${pkcs8}`, `${pkcs8}\ntext`, pkcs8.replaceAll('\n', '\r\n'), pkcs8.trim(), sec1.trim(),
  pkcs8.replaceAll('\n', String.raw`\n`), pkcs8.replaceAll('\n', ''), 'text', pkcs8.replace('M', '!'), pkcs8.split('\n').toSpliced(2, 1).join('\n'),
  pkcs8.replaceAll('\n', '  \n'), pkcs8.split('\n').map((line) => `  ${line}`).join('\n'),
  `-----BEGIN EC PARAMETERS-----\nBggqhkjOPQMBBw==\n-----END EC PARAMETERS-----\n${sec1}`,
  `-----BEGIN PRIVATE KEY-----\n${pkcs8.split('\n').slice(1, -2).join('')}\n-----END PRIVATE KEY-----\n`,
  `\uFEFF${pkcs8}`, `\uFEFF\uFEFF${pkcs8}`, `\n\uFEFF${pkcs8}`, padded(1), padded(3),
  pkcs8.replace('END PRIVATE', 'END PUBLIC'), pkcs8.split('\n').slice(0, -2).join('\n'),
  createPrivateKey(pkcs8).export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  pem(generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey, 'spki'),
  pem(ecKey('P-384')), pem(ecKey('P-384'), 'sec1'), pem(ecKey('secp256k1')),
  pem(generateKeyPairSync('ed25519').privateKey), pem(generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey),
  pem(generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey, 'pkcs1'),
];

const privateBytes = Buffer.from(jwk.priv, 'base64url');
const withPrivate = (change) => {
  const bytes = Buffer.from(privateBytes);
  change(bytes);
  return { priv: base64url(bytes) };
};
const flipped = (index) => withPrivate((bytes) => (bytes[index] ^= 1));
const jwkVariants = [
  {}, { alg: 'ML-DSA-65' }, { kty: 1 }, { kty: undefined, alg: undefined, pub: undefined, priv: undefined }, { priv: undefined }, { pub: '' },
  { pub: '', priv: '' }, { priv: 'AAAA' }, { pub: 3 }, { pub: null }, { pub: '!', priv: '=' }, { extra: true }, { pub: 'QQ' }, { pub: 'QR' }, { priv: ` ${jwk.priv}` },
  { priv: `${jwk.priv}=` }, { priv: jwk.priv.slice(0, -1) }, { pub: jwk.pub.replaceAll('-', '+') }, flipped(0), flipped(31), flipped(32), flipped(38), flipped(39),
  flipped(86), flipped(87), flipped(95), withPrivate((bytes) => bytes.fill(0, 39, 87)), withPrivate((bytes) => bytes.fill(255, 39, 87)),
].map((changes) => ({ changes: JSON.parse(JSON.stringify(changes)), removed: Object.keys(changes).filter((key) => changes[key] === undefined) }));
const jwkTexts = ['', '{', 'text', 'null', '[]', '1', '"x"', '{}', '{"kty":"AKP"}x'];
const configure = (es256PrivateKey, hybridPrivateKey) =>
  outcome(() => new JwtRepository({ es256PrivateKey, hybridPrivateKey, expiresIn: '1d' }).isConfigured());

const durations = [
  0, 1, 1.5, -5, 3600, '1d', '10m', '15 m', ' 2h ', '30s', '1500ms', '999ms', '1w', '1y', '3Y', '1D', '0s', '007d', '1.5h', '-1d', '', ' ', 'd', '1', '1 day', '1dd', '1\u00A0h',
  '\uFEFF1h', '1\u0085h', '１d', '99999999999999999999y', `${'9'.repeat(400)}s`, '1m s', '1ſ', '9007199254740993ms',
];

const signingCases = [
  [{}, {}],
  [{ sub: 'a', email: 'ann@example.com' }, {}],
  [{ exp: 1, sub: 'x', iat: 2, z: 1 }, { subject: 'y' }],
  [{ aud: 'first', b: 1 }, { audience: 'second', subject: 'user' }],
  [{ a: 1 }, { audience: '', subject: '' }],
  [{ b: 1, 10: 'ten', 2: 'two', a: null }, { expiresIn: 60 }],
  [{ nested: { list: [1, 'é漢😀', { x: 1e21 }], text: '\u2028"\\\u0000' } }, { expiresIn: '90 s' }],
  [{ jti: '0198f2f4', scopes: ['a', 'b'], connection: { id: 'x', type: 'restic' } }, { audience: 'restic', expiresIn: '10y' }],
  [{ numbers: [0, -0, 1.5, 1e-7, 123_456_789_012_345_680_000] }, { expiresIn: 1.5 }],
  [{ a: 1 }, { expiresIn: 'never' }],
];
const configurations = { hybrid: { hybrid }, es256: { es256: pkcs8 }, both: { hybrid, es256: pkcs8 }, none: {} };
const repository = (name) => {
  const { es256: es256PrivateKey, hybrid: hybridPrivateKey } = configurations[name];
  return new JwtRepository({ es256PrivateKey, hybridPrivateKey, expiresIn: '1h' });
};
const signed = signingCases.flatMap(([payload, options], index) =>
  (index < 2 ? ['hybrid', 'es256', 'both', 'none'] : [index % 4 === 0 ? 'hybrid' : 'es256']).map((name) => [
    name, payload, options, outcome(() => repository(name).sign(payload, options)),
  ]),
);

const craft = (payload, header = { alg: 'ES256', typ: 'JWT' }) => {
  const text = (value) => (typeof value === 'string' ? value : JSON.stringify(value));
  const signingInput = `${base64url(text(header))}.${base64url(text(payload))}`;
  return `${signingInput}.${sign('sha256', Buffer.from(signingInput), { key: es256, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
};
const seconds = Math.floor(NOW / 1000);
const claims = [
  [{}, {}], [{ exp: seconds }, {}], [{ exp: seconds + 1 }, {}], [{ exp: seconds + 0.5 }, {}], [{ exp: `${seconds + 9}` }, {}], [{ exp: null }, {}], [{ exp: 1e400 }, {}],
  [{ nbf: seconds }, {}], [{ nbf: seconds + 1 }, {}], [{ nbf: 'x' }, {}], [{ nbf: null }, {}], [{ nbf: seconds + 0.5 }, {}], [{ exp: 1, nbf: seconds + 9 }, { audience: 'x' }],
  [{ aud: 'a' }, { audience: 'a' }], [{ aud: 'a' }, { audience: 'b' }], [{ aud: ['a', 'b'] }, { audience: 'b' }], [{ aud: ['a', 1] }, { audience: 'c' }], [{}, { audience: 'a' }],
  [{ aud: '' }, { audience: '' }], [{ aud: { 0: 'a' } }, { audience: 'a' }], [{ aud: 'a' }, {}], [{ sub: 'a' }, { subject: 'a' }], [{ sub: 'a' }, { subject: 'b' }], [{}, { subject: 'b' }],
  [{ sub: '' }, { subject: '' }], [{}, { subject: '' }], [{ sub: 1 }, { subject: '1' }], [{ aud: 'x', sub: 'y' }, { audience: 'a', subject: 'b' }],
  ['[]', {}], ['null', {}], ['"x"', {}], ['1', {}], ['{', {}], ['', {}], [' {"a":1} ', {}], ['\uFEFF{}', {}], ['{"a":1,"a":2}', {}], ['{"__proto__":{"exp":1},"a":1}', {}], ['{"2":1,"1":2}', {}],
];
const headers = [
  { typ: 'JWT', alg: 'ES256' }, { alg: 'es256' }, { alg: 'none' }, { alg: 'HS256' }, { alg: 'ML-DSA-65-ES384' }, { alg: ['ES256'] }, { alg: null }, {}, '[]', '{"alg":"none","alg":"ES256"}', 'x',
];

const hybridToken = repository('hybrid').sign({ a: 1 }, { audience: 'web', subject: 'ann' });
const es256Token = repository('es256').sign({ a: 1 }, { audience: 'web', subject: 'ann' });
const bases = [hybridToken, es256Token];
const signatureOf = (token) => Buffer.from(token.split('.')[2], 'base64url');
const ecdsa = signatureOf(hybridToken).subarray(3309);
const integers = () => {
  const length = ecdsa[3];
  return [ecdsa.subarray(4, 4 + length), ecdsa.subarray(6 + length)];
};
const [r, s] = integers();
const integer = (value) => Buffer.concat([Buffer.of(2, value.length), value]);
const sequence = (...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.of(0x30, body.length), body]);
};
const P384_ORDER = BigInt('0xffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973');
const P256_ORDER = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
const toBytes = (value, length) => Buffer.from(value.toString(16).padStart(length * 2, '0'), 'hex');
const complement = (value, order) => order - BigInt(`0x${value.toString('hex')}`);
const minimal = (value) => {
  const bytes = toBytes(value, 48);
  const start = Math.min(bytes.findIndex((byte) => byte !== 0), 47);
  const trimmed = bytes.subarray(start);
  return trimmed[0] >= 0x80 ? Buffer.concat([Buffer.of(0), trimmed]) : trimmed;
};
const derVariants = [
  sequence(integer(r), integer(s)), sequence(integer(r), integer(minimal(complement(s, P384_ORDER)))), sequence(integer(Buffer.concat([Buffer.of(0), r])), integer(s)),
  Buffer.concat([Buffer.of(0x30, 0x81), ecdsa.subarray(1)]), Buffer.concat([ecdsa, Buffer.of(0)]), sequence(integer(r), integer(s), Buffer.of(5, 0)),
  sequence(integer(s), integer(r)), sequence(integer(Buffer.of(0)), integer(Buffer.of(0))), sequence(integer(Buffer.of(1)), integer(Buffer.of(1))), ecdsa.subarray(0, 10), Buffer.of(0x30),
  Buffer.concat([ecdsa, Buffer.alloc(104 - ecdsa.length)]), Buffer.concat([ecdsa, Buffer.alloc(105 - ecdsa.length)]), Buffer.concat([Buffer.of(0x31), ecdsa.subarray(1)]),
];
const plain = signatureOf(es256Token);
const plainVariants = [
  Buffer.concat([plain.subarray(0, 32), toBytes(complement(plain.subarray(32), P256_ORDER), 32)]), plain.subarray(0, 63), Buffer.concat([plain, Buffer.of(0)]), Buffer.alloc(64), Buffer.alloc(64, 255),
  Buffer.concat([plain.subarray(32), plain.subarray(0, 32)]), Buffer.concat([Buffer.of(0), plain.subarray(0, 32), Buffer.of(0), plain.subarray(32)]),
];
const lastCharacter = (token) => token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
const edits = [
  ...bases.flatMap((_, base) => [
    [base, []],
    ...[0, 1, 10, 31, 32, 48, 61, 63].map((index) => [base, [['flip', index]]]),
    [base, [['segment', 0, base64url('{"typ":"JWT","alg":"ES256"}')]]], [base, [['segment', 0, base64url('{"alg":"none"}')]]], [base, [['segment', 0, 'e30']]], [base, [['segment', 0, '!!']]],
    [base, [['segment', 1, base64url('{"a":2}')]]], [base, [['segment', 1, 'eyJhIjoxfQ']]], [base, [['segment', 1, '']]], [base, [['segment', 2, '']]], [base, [['segment', 2, 'A']]], [base, [['segment', 2, 'AA==']]],
  ]),
  ...[1000, 3292, 3300, 3308, 3309, 3310, 3311, 3312, 3320, 3340, 3360, 3380, 3400, signatureOf(hybridToken).length - 1].map((index) => [0, [['flip', index]]]),
  ...derVariants.map((bytes) => [0, [['ecdsa', bytes.toString('hex')]]]),
  ...plainVariants.map((bytes) => [1, [['signature', bytes.toString('hex')]]]),
];
const rawTokens = ['', '.', '..', 'a.b', 'a.b.c.d', 'e30.e30.e30', 'é.e30.e30', 'e30.e30.e30\n', ' e30.e30.e30', 'e30..e30', 'e3 0.e30.e30', lastCharacter(es256Token), `${es256Token}.`, es256Token.toUpperCase()];
const edited = (base, changes) => {
  const segments = bases[base].split('.');
  const signature = signatureOf(bases[base]);
  for (const [kind, first, second] of changes) {
    if (kind === 'segment') {
      segments[first] = second;
    } else if (kind === 'flip') {
      signature[first] ^= 1;
      segments[2] = base64url(signature);
    } else if (kind === 'ecdsa') {
      segments[2] = base64url(Buffer.concat([signature.subarray(0, 3309), Buffer.from(first, 'hex')]));
    } else {
      segments[2] = base64url(Buffer.from(first, 'hex'));
    }
  }
  return segments.join('.');
};
const check = (name, token, options = {}) => [outcome(() => repository(name).verify(token, options)), outcome(() => repository(name).decode(token))];

writeFixture('jwt.json', {
  now: NOW,
  keys,
  pems: pemVariants.map((text) => [text, configure(text, undefined)]),
  jwks: jwkVariants.map(({ changes, removed }) => {
    const changed = { ...jwk, ...changes };
    removed.forEach((key) => delete changed[key]);
    return [changes, removed, configure(undefined, JSON.stringify(changed))];
  }),
  jwkTexts: jwkTexts.map((text) => [text, configure(undefined, text)]),
  durations: durations.map((duration) => [duration, outcome(() => repository('es256').decode(repository('es256').sign({}, { expiresIn: duration })).exp)]),
  signed,
  crafted: [
    ...claims.map(([payload, options]) => [craft(payload), options]),
    ...headers.map((header) => [craft({}, header), {}]),
    ...rawTokens.map((token) => [token, {}]),
  ].map(([token, options]) => [token, options, ...check('both', token, options)]),
  bases,
  edited: edits.map(([base, changes]) => [base, changes, ...check('both', edited(base, changes), { audience: 'web' })]),
  foreign: [['hybrid', 1], ['es256', 0], ['none', 0], ['none', 1]].map(([name, base]) => [name, base, ...check(name, bases[base])]),
});
