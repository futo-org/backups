import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRandom, digest, fromPackages, writeFixture } from './support.mjs';

const { signUnsubscribeToken, verifyUnsubscribeToken } = await fromPackages('common/dist/email/index.js');
const { below, chance, pick, times } = createRandom(429);
const NOW = 1_798_459_872_987;

const message = (index = below(9)) => ({
  to: `user${index}@example.com`,
  subject: pick(['Your invite', 'é漢😀', '']),
  htmlBody: '<p>"hi"</p>',
  textBody: 'hi\n',
  ...(chance(0.5) ? { tag: pick(['invite', '']) } : {}),
  ...(chance(0.3) ? { headers: pick([{}, { 'List-Unsubscribe': '<https://x.test>', 2: 'b', 1: 'a' }]) } : {}),
});
const json = (status, body, headers = {}) => [status, '', headers, JSON.stringify(body)];
const limited = (retryAfter) => [429, 'Too Many Requests', retryAfter === undefined ? {} : { 'retry-after': retryAfter }, 'slow down'];
const delays = [undefined, '0', '0.2', '2', '1.0009', '-5', '', ' 3 ', 'soon', 'Wed, 21 Oct 2026 07:28:00 GMT', '1e3', '0x10', 'Infinity', '3000000', '0.0004', '2147483.647', '2147483.648'];
const sent = json(200, { id: 'email-1', extra: 1 });
const failures = [
  [422, 'Unprocessable Entity', {}, '{"message":"bad to"}'], [500, '', {}, ''], [403, 'Forbidden', {}, '\uFEFFno — é'], [400, 'Bad', {}, { hex: 'ff61c328' }], [200, 'OK', {}, ''], [200, 'OK', {}, 'text'],
  [200, 'OK', {}, '\uFEFF{"id":"with-bom"}'], json(200, {}), json(200, { id: 1 }), json(200, []), json(200, null), json(201, { id: 'created' }), json(202, { data: [] }), [302, 'Found', { location: '/x' }, 'moved'],
];
const batchResponse = (length, status = 200) => json(status, { data: Array.from({ length }, (_, index) => ({ id: `email-${index}` })) });
const idempotencyKey = () => pick([undefined, undefined, '', 'campaign-1/batch-1']);
const scenario = (values) => ({ pause: pick([0, 0, 0, 100, 499, 500, 5000]), idempotencyKey: idempotencyKey(), ...values });
const batchOf = (length) => Array.from({ length }, (_, index) => message(index));

const scenarios = [
  ...failures.map((failure) => scenario({ message: message(), responses: [failure] })),
  ...delays.map((delay) => scenario({ message: message(), responses: [limited(delay), limited(delay), sent] })),
  scenario({ message: message(), responses: [limited('1'), limited(), limited('2'), limited('9')] }),
  scenario({ message: message(), responses: [limited(), failures[0]] }),
  ...[['before'], ['fetch', 0], ['fetch', 1], ['log', 0], ['log', 1], ['sleep', 0], ['sleep', 1], ['sleep', 2]].flatMap((abort) => [
    scenario({ pause: 0, message: message(), abort, responses: [limited('1'), limited(), sent] }),
    scenario({ pause: 0, message: message(), abort, responses: [sent] }),
  ]),
  scenario({ batch: [], responses: [] }),
  ...[1, 2, 5].map((length) => scenario({ batch: batchOf(length), responses: [batchResponse(length)] })),
  scenario({ batch: batchOf(2), responses: [batchResponse(1)] }),
  scenario({ batch: batchOf(2), responses: [batchResponse(3)] }),
  ...failures.map((failure) => scenario({ batch: batchOf(2), responses: [failure] })),
  scenario({ batch: batchOf(1), responses: [limited(), limited(), limited(), limited()] }),
  ...Array.from({ length: 25 }, () => scenario({ message: message(), responses: [...times(3, () => limited(pick(delays))), pick([sent, ...failures])] })),
  ...[['1', '2'], ['', ''], ['3']].map((values) =>
    scenario({ message: message(), responses: [[429, '', values.map((value) => ['retry-after', value]), ''], sent] }),
  ),
];
const chunked = ['campaign', '', undefined].map((key) => ({
  pause: 0, idempotencyKey: key, batch: 201,
  responses: [batchResponse(100), failures[0], batchResponse(1)],
}));

const run = (environment, given) =>
  JSON.parse(execFileSync(process.execPath, ['--disable-warning=TimeoutOverflowWarning', '--disable-warning=TimeoutNegativeWarning', '--disable-warning=TimeoutNaNWarning', fileURLToPath(new URL('email-worker.mjs', import.meta.url)), JSON.stringify({ scenarios: given, now: NOW })], {
    env: { PATH: process.env.PATH, ...environment }, encoding: 'utf8', maxBuffer: 1e8,
  }));
const key = { RESEND_API_KEY: 're_test' };
const small = scenarios.slice(0, 2);
const environments = [
  [{ ...key }, scenarios],
  [{ ...key, RESEND_MIN_REQUEST_INTERVAL_MS: '0', RESEND_API_URL: 'https://resend.test/base/path?x=1' }, [...scenarios.slice(0, 16), ...chunked]],
  [{}, [...small, scenario({ batch: batchOf(2), responses: [] }), scenario({ batch: [], responses: [] })]],
  [{ RESEND_API_KEY: '' }, small],
  [{ ...key, EMAIL_FROM_ADDRESS: '', RESEND_API_URL: ' HTTP://Resend.Test:80 ', RESEND_MIN_REQUEST_INTERVAL_MS: ' 0x20 ' }, small],
  ...['', 'x', '1.5', '-1', '1e3', 'Infinity', 'NaN', '9007199254740993', '1e400'].map((interval) => [{ ...key, RESEND_MIN_REQUEST_INTERVAL_MS: interval }, small]),
  ...['', 'resend', 'mailto:x@y', 'https://', 'http:resend.test', 'file:///x', 'https://a b', 'https://é.test/'].map((url) => [{ ...key, RESEND_API_URL: url }, small]),
  [{ RESEND_API_URL: '', RESEND_MIN_REQUEST_INTERVAL_MS: '-1.5' }, []],
];
const compact = ([given, result, trace, now]) => [
  given, result.ok?.length > 50 ? { ok: digest(JSON.stringify(result.ok)) } : result, trace.map(([kind, details]) => [kind, details?.body?.length > 700 ? { ...details, body: digest(details.body) } : details]), now,
];
const emails = ['ann@example.com', ' Ann@Example.COM\n', 'İ@x', 'ΟΔΟΣ', 'é漢😀@x', '', '\uFEFFa\u0085'];
const secrets = ['secret', '', 'é', 'k'.repeat(200)];
const tokens = emails.flatMap((email) => secrets.map((secret) => [email, secret, signUnsubscribeToken(email, secret)]));
const [first] = tokens;
const [encoded, signature] = first[2].split('.');
const variants = [
  first[2], '', '.', encoded, `${encoded}.`, `.${signature}`, `${first[2]}.`, `${first[2]}.x`, `${encoded}=.${signature}`, `${encoded}.${signature}=`, `${encoded}!.${signature}`, ` ${first[2]}`,
  `${encoded}.${signature.slice(0, -1)}`, `${encoded}.${signature.toLowerCase()}`, `${encoded.toLowerCase()}.${signature}`, `/w.${signature}`, 'a.b',
];
writeFixture('email.json', {
  now: NOW,
  environments: environments.map(([environment, given]) => {
    const { error, enabled, results } = run(environment, given);
    return [environment, enabled ?? null, error ?? null, results?.map((result) => compact(result)) ?? null];
  }),
  signed: tokens,
  verified: [
    ...tokens.flatMap(([, secret, token]) => [[token, secret], [token, 'other']]),
    ...variants.map((token) => [token, 'secret']),
  ].map(([token, secret]) => [token, secret, verifyUnsubscribeToken(token, secret)]),
});
