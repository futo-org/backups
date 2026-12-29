import { jest } from '@jest/globals';
import { adminEnv } from '@oracle/env.admin.ts';
import { ColumboRepository as OriginalColumbo } from '@oracle/repositories/columbo.repository.ts';
import { CryptoRepository as OriginalCrypto } from '@oracle/repositories/crypto.repository.ts';
import { FutoBackupsBotRepository as OriginalBot } from '@oracle/repositories/futoBackupsBot.repository.ts';
import { StorageRepository as OriginalStorage } from '@oracle/repositories/storage.repository.ts';
import { sign } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { ColumboRepository } from 'src/repositories/columbo.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { FutoBackupsBotRepository } from 'src/repositories/futoBackupsBot.repository.js';
import { ResticJwtRepository } from 'src/repositories/resticJwt.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { startCapture } from '../../js/capture.mjs';
import { stopDate } from '../../js/clock.mjs';
import { isError, settle } from '../../js/outcome.mjs';
import { randomSource } from '../../js/random.mjs';

const NOW = Date.UTC(2026, 11, 3, 4, 5, 6, 700);
const fromApi = createRequire(path.join(process.cwd(), 'package.json'));
const common = path.resolve(path.dirname(fromApi.resolve('@common/server/jwt')), '..');
const { JwtRepository: OriginalJwt } = await import(`@ts-original${common}/jwt/jwt.repository.js`);

let capture;

beforeAll(async () => {
  stopDate(NOW);
  capture = await startCapture();
});

afterAll(async () => {
  await capture.close();
  jest.useRealTimers();
});

const observe = async (repository, respond, run) => {
  capture.requests.length = 0;
  capture.respond = respond;
  const outcome = await settle(() => run(repository));
  return { outcome, requests: [...capture.requests] };
};

const compare = async (Original, Ported, respond, run) => {
  expect(Ported).not.toBe(Original);
  const expected = await observe(new Original(), respond, run);
  expect(await observe(new Ported(), respond, run)).toStrictEqual(expected);
  return expected;
};

const answers = {
  accepted: { status: 202, body: { id: 'job_1', extra: true } },
  'a running job': { body: { id: 'job_1', status: 'running' } },
  'a finished job': {
    body: {
      id: 'job_1',
      status: 'done',
      note: 'é',
      queries: ['a'],
      toolCalls: 3,
      promptTokens: 1.5,
      completionTokens: 0,
      x: 1,
    },
  },
  'a failed job': { body: { id: 'job_1', status: 'failed', error: 'no' } },
  'an unknown status': { body: { id: 'job_1', status: 'weird' } },
  'wrong types': { body: { id: 1, status: 'done', note: null, queries: [1, 'a', null], toolCalls: '3' } },
  'an array': { body: [] },
  'no body': { status: 204, body: '' },
  'not JSON': { body: '<html>' },
  'a missing job': { status: 404, body: { message: 'gone' } },
  'a failure': { status: 500, statusText: 'Custom Reason', body: 'bodé' },
  'a failure without reason': { status: 503, statusText: '', body: '' },
  'a redirect to a failure': { status: 401, body: {} },
  dropped: 'drop',
  'a job that breaks off': { body: { id: 'job_1', status: 'running' }, ending: 'broken' },
  'a missing job that breaks off': { status: 404, body: { message: 'gone' }, ending: 'broken' },
  'a failure that breaks off': { status: 500, body: 'bodé', ending: 'broken' },
};

const eachAnswer = it.each(Object.entries(answers));

describe('ColumboRepository', () => {
  beforeAll(() => Object.assign(adminEnv, { COLUMBO_URL: `${capture.origin}/base?x=1`, INTERNAL_SECRET: 'shh é' }));

  eachAnswer('startInvestigation: %s', async (_, answer) => {
    const start = (columbo) => columbo.startInvestigation('user_1', 'why "é" \u{1F600}\n\u2028');
    await compare(OriginalColumbo, ColumboRepository, () => answer, start);
  });

  eachAnswer('getInvestigation: %s', async (_, answer) => {
    const { requests } = await compare(
      OriginalColumbo,
      ColumboRepository,
      () => answer,
      (columbo) => columbo.getInvestigation("a/b é?#'()"),
    );
    expect(requests).toHaveLength(1);
  });

  it('enabled follows the settings, and a missing address fails', async () => {
    const address = adminEnv.COLUMBO_URL;
    for (const COLUMBO_URL of ['', 'nonsense', address]) {
      Object.assign(adminEnv, { COLUMBO_URL });
      await compare(
        OriginalColumbo,
        ColumboRepository,
        () => ({}),
        (columbo) => columbo.enabled,
      );
      await compare(
        OriginalColumbo,
        ColumboRepository,
        () => ({ body: { id: '1' } }),
        (columbo) => columbo.startInvestigation('u', 'p'),
      );
    }
  });
});

describe('FutoBackupsBotRepository', () => {
  beforeAll(() =>
    Object.assign(adminEnv, { FUTO_BACKUPS_BOT_URL: `${capture.origin}/base`, INTERNAL_SECRET: 'secret' }),
  );

  eachAnswer('closeDrop: %s', async (_, answer) => {
    const { requests } = await compare(
      OriginalBot,
      FutoBackupsBotRepository,
      () => answer,
      (bot) => bot.closeDrop('batch', 'channel "é"', 'message'),
    );
    expect(requests).toHaveLength(1);
  });

  it('enabled follows the settings, and a missing address fails', async () => {
    const address = adminEnv.FUTO_BACKUPS_BOT_URL;
    for (const FUTO_BACKUPS_BOT_URL of ['', address]) {
      Object.assign(adminEnv, { FUTO_BACKUPS_BOT_URL });
      await compare(
        OriginalBot,
        FutoBackupsBotRepository,
        () => ({}),
        (bot) => bot.enabled,
      );
      await compare(
        OriginalBot,
        FutoBackupsBotRepository,
        () => ({}),
        (bot) => bot.closeDrop('b', 'c', 'm'),
      );
    }
  });
});

describe('CryptoRepository', () => {
  it.each(['', 'a', 'é\u{1F600}\0', 'x'.repeat(100_000)])('sha256Hex', async (value) => {
    await compare(OriginalCrypto, CryptoRepository, undefined, (crypto) => crypto.sha256Hex(value));
  });

  it.each([0, 1, 16, 32, 1000])('randomHex(%i)', (bytes) => {
    const ported = new CryptoRepository().randomHex(bytes);
    expect(ported).toMatch(/^[\da-f]*$/);
    expect(ported).toHaveLength(new OriginalCrypto().randomHex(bytes).length);
    if (bytes > 15) {
      expect(new CryptoRepository().randomHex(bytes)).not.toBe(ported);
    }
  });
});

describe('StorageRepository', () => {
  let directory;

  let listener;

  beforeAll(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'testbridge-'));
    await fs.writeFile(path.join(directory, 'secret'), 'x', { mode: 0 });
    await fs.symlink('loop', path.join(directory, 'loop'));
    listener = createServer();
    await new Promise((resolve) => listener.listen(path.join(directory, 'socket'), resolve));
  });
  afterAll(async () => {
    await new Promise((resolve) => listener.close(resolve));
    await fs.rm(directory, { recursive: true });
  });

  it.each([
    ['text', 'é\u{1F600}\r\n\0'],
    ['nothing', ''],
    ['a byte order mark', Buffer.from([0xef, 0xbb, 0xbf, 0x61])],
    ['broken UTF-8', Buffer.from([0x61, 0xff, 0xf0, 0x9f, 0x98, 0x62, 0xed, 0xa0, 0x80])],
  ])('reads %s', async (_, content) => {
    const file = path.join(directory, 'a é.txt');
    await fs.writeFile(file, content);
    await compare(OriginalStorage, StorageRepository, undefined, (storage) => storage.readFile(file));
  });

  it.each(['missing', '', '.', 'secret', 'secret/x', 'loop', 'socket', 'n'.repeat(300)])(
    'fails for %j',
    async (name) => {
      const file = name && path.join(directory, name);
      const { outcome } = await compare(OriginalStorage, StorageRepository, undefined, (storage) =>
        storage.readFile(file),
      );
      expect(outcome.thrown).toBeDefined();
    },
  );
});

describe('ResticJwtRepository', () => {
  const { JWT_PRIVATE_KEY: es256PrivateKey, JWT_HYBRID_PRIVATE_KEY: hybridPrivateKey } = process.env;
  const settings = {
    hybrid: { es256PrivateKey, hybridPrivateKey, expiresIn: '1d' },
    ES256: { es256PrivateKey, expiresIn: 3600 },
    'no keys': { expiresIn: '1d' },
  };
  const tokensOf = [
    [{ user: 'u', repository: 'r', writeOnce: false, storageCluster: 'c', connection: 'immich' }],
    [{ a: undefined, n: null, e: 'é"/<', nested: { b: [1, 0.1, -0] } }, { expiresIn: '2w' }],
    [
      { sub: 'x', aud: 'y', iat: 1, exp: 2 },
      { audience: 'support-logs', subject: 's', expiresIn: 21_600 },
    ],
    [{}, { expiresIn: '1500 ms', audience: '', subject: '' }],
    [{}, { expiresIn: '1x' }],
    [{}, { expiresIn: 0 }],
    [{}, { expiresIn: '' }],
  ];
  const portraitOf = (work) => settle(async () => work());

  it.each(Object.entries(settings))('signs and verifies with %s', async (_, keys) => {
    const [original, ported] = [new OriginalJwt(keys), new ResticJwtRepository(keys)];
    expect(ResticJwtRepository.prototype).not.toBeInstanceOf(OriginalJwt);
    expect(ported.isConfigured()).toBe(original.isConfigured());
    for (const parameters of tokensOf) {
      const expected = await portraitOf(() => original.sign(...parameters));
      const actual = await portraitOf(() => ported.sign(...parameters));
      if (expected.thrown) {
        expect(actual).toStrictEqual(expected);
        continue;
      }
      const [token, rust] = [expected.returned, actual.returned];
      expect(rust.split('.').slice(0, 2)).toEqual(token.split('.').slice(0, 2));
      const { audience, subject } = parameters[1] ?? {};
      const broken = `${token.slice(0, -8)}AAAAAAAA`;
      for (const candidate of [token, rust, broken, `${token}=`, `${token}\n`, 'a.b', 'YQ.YQ.YQ', '']) {
        for (const options of [undefined, { audience, subject }, { audience: 'other' }, { subject: 'other' }]) {
          expect(await portraitOf(() => ported.verify(candidate, options))).toStrictEqual(
            await portraitOf(() => original.verify(candidate, options)),
          );
        }
        expect(await portraitOf(() => ported.decode(candidate))).toStrictEqual(
          await portraitOf(() => original.decode(candidate)),
        );
      }
    }
  });

  it('judges random claims and headers alike', async () => {
    const keys = { es256PrivateKey, expiresIn: '1d' };
    const [original, ported] = [new OriginalJwt(keys), new ResticJwtRepository(keys)];
    const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const seconds = Math.floor(NOW / 1000);
    const messages = new Set();
    for (let seed = 0; seed < 3000; seed++) {
      const { pick, partial } = randomSource(seed);
      const time = () => pick([seconds, seconds - 1, seconds + 1, seconds + 0.5, 0, -1, 1e20, null, '9', true, [], {}]);
      const claims = partial(
        {
          exp: pick([seconds + 60, time()]),
          nbf: time(),
          iat: time(),
          aud: pick(['a', '', ['a'], ['b', 'a'], [], ['b'], 5, null, {}]),
          sub: pick(['s', '', 5, null, ['s']]),
          user: 'é',
        },
        0.4,
      );
      const header = partial(
        { alg: pick(['ES256', 'ES256', 'ES256', 'none', 'HS256', 5]), typ: 'JWT', crit: ['x'] },
        0.1,
      );
      const payload = pick([claims, claims, claims, claims, claims, claims, null, [], 'text', 5]);
      const signed = `${encode(header)}.${encode(payload)}`;
      const key = { key: es256PrivateKey, dsaEncoding: pick(['ieee-p1363', 'ieee-p1363', 'ieee-p1363', 'der']) };
      const token = `${signed}.${sign('sha256', Buffer.from(signed), key).toString('base64url')}`;
      const options = partial({ audience: pick(['a', '']), subject: pick(['s', '']) }, 0.5);
      for (const method of ['verify', 'decode']) {
        const expected = await portraitOf(() => original[method](token, options));
        try {
          expect(await portraitOf(() => ported[method](token, options))).toStrictEqual(expected);
        } catch (error) {
          error.message = `${JSON.stringify([header, payload, options])}: ${error.message}`;
          throw error;
        }
        messages.add(expected.thrown?.message ?? 'returned');
      }
    }
    expect(messages.size).toBeGreaterThan(5);
  });

  it.each([
    { es256PrivateKey: 'x', expiresIn: 1 },
    { hybridPrivateKey: 'x', expiresIn: 1 },
    { hybridPrivateKey: '{}', expiresIn: 1 },
  ])('refuses the keys %j', async (keys) => {
    const { thrown } = await portraitOf(() => new ResticJwtRepository(keys));
    const { own, ...expected } = (await portraitOf(() => new OriginalJwt(keys))).thrown;
    expect(thrown).toMatchObject({ ...expected, own: own.code ? { code: own.code } : {} });
  });
});

// `ResendError` is not exported, so the bridge makes a plain error of it.
describe('EmailRepository', () => {
  const variables = { RESEND_API_KEY: 're_key', RESEND_MIN_REQUEST_INTERVAL_MS: '0', EMAIL_FROM_ADDRESS: 'Ü <a@b.c>' };
  const logs = [];
  const logger = Object.fromEntries(
    ['info', 'warn', 'error'].map((level) => [level, (subject, message) => logs.push([level, message, subject])]),
  );
  let repositories;

  const { err: serialize } = createRequire(`${common}/index.js`)('pino').stdSerializers;
  // The frames of a stack differ, and pino gives the internal name of the class of zod.
  const fieldsOf = (subject) => {
    const { stack, type, ...fields } = isError(subject) ? JSON.parse(JSON.stringify(serialize(subject))) : subject;
    return stack ? { ...fields, type: type.replace('ZodRealError', 'ZodError') } : subject;
  };
  const takeLogs = () => logs.splice(0).map(([level, message, subject]) => [level, message, fieldsOf(subject)]);

  beforeAll(async () => {
    Object.assign(process.env, variables, { RESEND_API_URL: `${capture.origin}/ignored` });
    jest.resetModules();
    const { EmailRepository: OriginalEmail } = await import(`@ts-original${common}/email/email.repository.js`);
    const { EmailRepository } = await import(`${common}/email/email.repository.js`);
    expect(EmailRepository).not.toBe(OriginalEmail);
    const { setLogSink } = await import('../../js/glue.mjs');
    setLogSink((level, _, message, fields) => logs.push([level, message, fields.err ?? fields]));
    repositories = [new OriginalEmail(logger), new EmailRepository(logger)];
  });

  const message = (to = 'a@b.c') => ({ to, subject: 'S é "q"', htmlBody: '<p>\u{1F600}', textBody: 't\n' });
  const batch = (length) => Array.from({ length }, (_, index) => message(`${index}@b.c`));
  const queued = (request) => ({ body: { data: JSON.parse(request.body).map((_, index) => ({ id: `e${index}` })) } });
  const limited = (request, index) =>
    index < 2 ? { status: 429, headers: { 'retry-after': '0' } } : { body: { id: 'e' } };

  const sends = {
    'an email': [() => ({ body: { id: 'e1' } }), (email) => email.send(message())],
    'a tag, headers and a key': [
      () => ({ body: { id: 'e1' } }),
      (email) =>
        email.send({ ...message(), tag: 'x', headers: { 'List-Unsubscribe': '<u>' } }, { idempotencyKey: 'k/1' }),
    ],
    'a refusal': [() => ({ status: 422, body: { message: 'bad é' } }), (email) => email.send(message())],
    'an odd answer': [() => ({ body: { id: 1 } }), (email) => email.send(message())],
    'a rate limit': [limited, (email) => email.send(message())],
    'no emails': [queued, (email) => email.sendBatch([])],
    'a batch': [queued, (email) => email.sendBatch(batch(2), { idempotencyKey: 'camp' })],
    'three batches': [queued, (email) => email.sendBatch(batch(201), { idempotencyKey: 'camp' })],
    'a batch that fails between others': [
      (request, index) => (index === 1 ? { status: 500, body: 'x' } : queued(request)),
      (email) => email.sendBatch(batch(201)),
    ],
    'a short batch': [() => ({ body: { data: [] } }), (email) => email.sendBatch(batch(1))],
    'an odd batch': [() => ({ body: {} }), (email) => email.sendBatch(batch(1))],
    'a dropped batch': [() => 'drop', (email) => email.sendBatch(batch(1))],
    'a rate limit that breaks off': [
      (...call) => ({ ...limited(...call), ...(call[1] < 2 && { ending: 'broken' }) }),
      (email) => email.send(message()),
    ],
    'an answer that breaks off': [() => ({ body: { id: 'e' }, ending: 'broken' }), (email) => email.send(message())],
    'a failed batch that breaks off': [
      () => ({ status: 500, body: 'x', ending: 'broken' }),
      (email) => email.sendBatch(batch(1)),
    ],
  };

  it.each(Object.entries(sends))('%s', async (_, [respond, run]) => {
    const [original, ported] = repositories;
    const expected = await observe(original, respond, run);
    const { thrown } = expected.outcome;
    if (thrown?.class.name === 'ResendError') {
      thrown.class = 'Error';
    }
    const expectedLogs = takeLogs();
    expect(await observe(ported, respond, run)).toStrictEqual(expected);
    expect(takeLogs()).toEqual(expectedLogs);
    expect(ported.isEnabled()).toBe(original.isEnabled());
  });
});

describe('LoggerRepository', () => {
  const lines = [];
  const written = [];
  let original;
  let ported;

  beforeAll(async () => {
    const { LoggerRepository: Original } = await import(`@ts-original${common}/otel/logger.repository.js`);
    const { LoggerRepository } = await import(`${common}/otel/logger.repository.js`);
    const { setLogSink } = await import('../../js/glue.mjs');
    expect(LoggerRepository).not.toBe(Original);
    const pino = createRequire(`${common}/index.js`)('pino');
    original = new Original();
    original.logger = pino({ level: 'trace', base: null, timestamp: false }, { write: (line) => lines.push(line) });
    // The log of the host implies a missing message like pino does.
    setLogSink((level, _, message, fields) => {
      const msg = message || fields.err?.message;
      written.push({ level, ...fields, ...(msg && { msg }) });
    });
    ported = new LoggerRepository();
  });

  const cause = Object.assign(new RangeError('deep é'), { code: 'E_DEEP' });
  const subjects = {
    'a message': ['m é "q"\n'],
    'an error': [new Error('no')],
    'an error and a message': [new TypeError('no'), 'while working'],
    'an error with fields': [Object.assign(new Error('no'), { code: 'X', status: 4, detail: { a: [1, null] } }), 'm'],
    'an error with a cause': [new Error('no', { cause }), 'm'],
    'an error with a cause that is no error': [new Error('no', { cause: 'text' }), 'm'],
    'an error without a message': [new Error(''), 'm'],
    fields: [{ a: 1, b: undefined, c: null, d: new Date(0), nested: { e: [true, undefined] } }, 'm'],
    'fields alone': [{ a: 1 }],
    'an error in another field': [{ error: cause, a: 1 }, 'm'],
    nothing: [undefined, 'm'],
    null: [null, 'm'],
  };

  const withoutStack = (line) => {
    const { err, ...rest } = JSON.parse(JSON.stringify(line));
    const { stack, ...error } = err ?? {};
    return err ? { ...rest, err: { ...error, isTraced: stack !== undefined } } : rest;
  };
  const LEVELS = { 20: 'debug', 30: 'info', 40: 'warn', 50: 'error' };

  it.each(Object.entries(subjects))('writes %s', (_, parameters) => {
    for (const method of ['debug', 'info', 'warn', 'error']) {
      original[method](...parameters);
      ported[method](...parameters);
    }
    const expected = lines.splice(0).map((line) => {
      const { level, ...rest } = JSON.parse(line);
      return withoutStack({ level: LEVELS[level], ...rest });
    });
    expect(written.splice(0).map((line) => withoutStack(line))).toEqual(expected);
    expect(expected).toHaveLength(4);
  });
});
