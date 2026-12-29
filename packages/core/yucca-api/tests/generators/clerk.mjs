import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { createServer } from 'node:net';
import timers from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const original = new URL('../../../../yucca-api/src/repositories/clerk.repository.ts', import.meta.url);
const require = createRequire(original);

const pauses = [];
timers.setTimeout = async (delay) => {
  const timer = setTimeout(() => {}, delay);
  pauses.push(Math.trunc(timer._idleTimeout));
  clearTimeout(timer);
};
syncBuiltinESMExports();
process.on('warning', () => {});

const importOriginal = async () => {
  const typescript = require('typescript');
  const { outputText } = typescript.transpileModule(readFileSync(original, 'utf8'), {
    compilerOptions: { module: typescript.ModuleKind.ESNext, target: typescript.ScriptTarget.ES2022 },
  });
  const zod = pathToFileURL(require.resolve('zod')).href;
  const source = outputText.replace("from 'zod'", `from '${zod}'`);
  return import(`data:text/javascript,${encodeURIComponent(source)}`);
};

const { ClerkRepository } = await importOriginal();

const answers = [];
const requests = [];
const server = createServer((socket) => {
  let received = '';
  socket.on('error', () => {});
  socket.on('data', (chunk) => {
    received += chunk.toString('latin1');
    const end = received.indexOf('\r\n\r\n');
    const length = Number(/^content-length: (\d+)/im.exec(received)?.[1] ?? 0);
    if (end !== -1 && received.length >= end + 4 + length) {
      requests.push(received);
      received = '';
      const [bytes, ending] = [answers.shift()].flat();
      socket.write(Buffer.from(bytes, 'latin1'));
      if (ending === 'cut') {
        socket.end();
      }
    }
  });
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address();

const answer = (status, body, headers = []) => {
  const bytes = Buffer.from(body).toString('latin1');
  const lines = [`HTTP/1.1 ${status} Status`, `content-length: ${bytes.length}`, ...headers];
  return `${lines.join('\r\n')}\r\n\r\n${bytes}`;
};
const unfinished = (status, ending, headers = []) => [answer(status, 'partial', ['content-length: 100', ...headers]).replace(/content-length: \d+\r\n/, ''), ending];
const json = (body, status = 200) => answer(status, JSON.stringify(body));
const limited = (...values) =>
  answer(
    429,
    'slow down',
    values.map((value) => `retry-after: ${value}`),
  );

const created = json({ id: 'user_1', external_id: 'sub-1' });
const page = (length) =>
  json(Array.from({ length }, (_, index) => ({ id: `user_${index}`, external_id: index % 2 ? `sub-${index}` : null })));
const password = { password_digest: '$2b$10$hash', password_hasher: 'bcrypt', skip_password_checks: true };
const input = {
  external_id: 'sub-1',
  email_address: ['ada@futo.org'],
  email_address_identification_status: ['verified'],
  first_name: 'Ada \u{1F600}',
  last_name: undefined,
  ...password,
  skip_legal_checks: true,
  totp_secret: undefined,
};

const delays = [
  '0',
  '0.2',
  '2',
  '-5',
  '',
  ' 3 ',
  'soon',
  'Wed, 21 Oct 2026 07:28:00 GMT',
  '1e3',
  '0x10',
  'Infinity',
  '3000000',
  '1.001',
  '4.35',
  '\u00A05',
];

const damaged = answer(404, 'not gzip', ['content-encoding: gzip']);

const scenarios = [
  ['listUsers', [], [page(0)]],
  ['listUsers', [], [page(3)]],
  ['listUsers', [], [page(500), limited('1'), page(2)]],
  ['listUsers', [], [json({ errors: [] }, 401)]],
  ['listUsers', [], [json([{ id: 1 }])]],
  ['createUser', [input], [created]],
  ['createUser', [input], [answer(422, '{"errors":[{"message":"занято"}]}')]],
  ['createUser', [input], [json({ id: 'user_1' })]],
  ['updatePassword', ['user/1?é', password], [created]],
  ['updatePassword', ['user_1', password], [answer(200, 'text')]],
  ['deleteUser', ['user_1'], [json({ deleted: true })]],
  ['deleteUser', ['user_1'], [answer(404, '')]],
  ['deleteUser', ['user_1'], [answer(500, [0xff, 0x61, 0xc3, 0x28])]],
  ['deleteUser', ['user_1'], [answer(200, '\uFEFF{}')]],
  ['deleteUser', ['user_1'], Array.from({ length: 5 }, () => limited())],
  ['deleteUser', ['user_1'], [limited('1', '2'), limited('', ''), json({})]],
  ['deleteUser', ['user_1'], [unfinished(404, 'cut')]],
  ['deleteUser', ['user_1'], [unfinished(404, 'stalled')]],
  ['deleteUser', ['user_1'], [damaged]],
  ['deleteUser', ['user_1'], [unfinished(500, 'cut')]],
  ['deleteUser', ['user_1'], [unfinished(429, 'cut'), unfinished(429, 'stalled', ['retry-after: 2']), json({})]],
  ['deleteUser', ['user_1'], Array.from({ length: 5 }, () => unfinished(429, 'cut'))],
  ['createUser', [input], [unfinished(429, 'cut'), created]],
  ['createUser', [input], [unfinished(404, 'cut')]],
  ['createUser', [input], [answer(302, '', ['location: /v1/elsewhere']), created]],
  ['createUser', [input], [answer(307, '', ['location: /v1/elsewhere?a=b']), created]],
  ['deleteUser', ['.'], [json({})]],
  ['deleteUser', ['..'], [json({})]],
  ['deleteUser', ['user_1'], [json({})], { secretKey: ' spaced\t' }],
  ['deleteUser', ['user_1'], [json({})], { secretKey: '' }],
  ['deleteUser', ['user_1'], [json({})], { secretKey: null }],
  ['deleteUser', ['user_1'], [json({})], { secretKey: 'cl\u00E9' }],
  ['deleteUser', ['user_1'], [], { secretKey: 'ключ' }],
  ['deleteUser', ['user_1'], [], { secretKey: 'a\nb' }],
  ['deleteUser', ['user_1'], [], { baseUrl: 'clerk' }],
  ['deleteUser', ['user_1'], [], { baseUrl: '' }],
  ['deleteUser', ['user_1'], [], { baseUrl: 'http://127.0.0.1:1/v1' }],
  ['deleteUser', ['user_1'], [], { baseUrl: 'http://user:word@127.0.0.1/v1' }],
  ...delays.map((delay) => ['deleteUser', ['user_1'], [limited(delay), limited(delay), json({})]]),
];

const run = async ([method, parameters, given, { secretKey = 'sk_test', baseUrl = `http://127.0.0.1:${port}/v1` } = {}]) => {
  answers.splice(0, answers.length, ...given);
  requests.length = 0;
  pauses.length = 0;
  let outcome;
  try {
    outcome = {
      ok: (await new ClerkRepository(secretKey ?? undefined, baseUrl)[method](...parameters)) ?? null,
    };
  } catch (error) {
    outcome = { error: [error.constructor.name, error.message] };
  }
  const sent = requests.map((request) => request.replace(`127.0.0.1:${port}`, 'HOST'));
  const target = { secretKey, baseUrl: baseUrl.replace(`127.0.0.1:${port}`, 'HOST') };
  return { ...target, method, parameters, answers: given, outcome, requests: sent, pauses: [...pauses] };
};

const lines = [];
for (const scenario of scenarios) {
  lines.push(JSON.stringify(await run(scenario)));
}
writeFileSync(new URL('../fixtures/clerk.json', import.meta.url), `[\n${lines.join(',\n')}\n]\n`);
process.exit(0);
