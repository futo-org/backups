import { jest } from '@jest/globals';
import { apiEnv } from '@oracle/env.api.ts';
import { env } from '@oracle/env.ts';
import { BillingCheckoutService as OriginalCheckouts } from '@oracle/services/api/billingCheckout.service.ts';
import { RepositoryService as OriginalRepositories } from '@oracle/services/api/repository.service.ts';
import { SupportLogService as OriginalSupportLogs } from '@oracle/services/api/supportLog.service.ts';
import { generateKeyPairSync } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { BillingCheckoutService } from 'src/services/api/billingCheckout.service.js';
import { RepositoryService } from 'src/services/api/repository.service.js';
import { SupportLogService } from 'src/services/api/supportLog.service.js';
import { startCapture } from '../../js/capture.mjs';
import { stopDate } from '../../js/clock.mjs';
import { isError, settle } from '../../js/outcome.mjs';

const NOW = Date.UTC(2026, 11, 3, 4, 5, 6, 700);
const HOUR = 3_600_000;
const fromApi = createRequire(path.join(process.cwd(), 'package.json'));
const common = path.resolve(path.dirname(fromApi.resolve('@common/server/jwt')), '..');
const { JwtRepository: OriginalJwt } = await import(`@ts-original${common}/jwt/jwt.repository.js`);
const { JwtRepository } = await import(`${common}/jwt/jwt.repository.js`);

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const keys = { es256PrivateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }), expiresIn: '1d' };
const auth = { id: 'u', name: 'Ada <&>', email: 'a@b.c', sessionId: 's', connectionId: 'c', features: {} };
const initial = [env, apiEnv].map((settings) => [settings, { ...settings }]);

beforeAll(() => stopDate(NOW));
afterAll(() => {
  jest.useRealTimers();
  for (const [settings, values] of initial) {
    Object.assign(settings, values);
  }
});

const contentsOf = (token) => token.split('.').slice(0, 2).join('.');

describe('tokens of the user-facing services', () => {
  const nothing = { addContext: () => {}, ensureEnabled: () => {}, ensureBackupAllowed: async () => {} };
  const updates = [];
  const customers = {
    getCustomerByUser: async () => ({ id: 'c', providerCustomerId: 'cus' }),
    updateConfirmedIp: async (userId, ip) => {
      updates.push([userId, ip]);
      return { numUpdatedRows: 1n };
    },
  };
  const subscriptions = { getLatestSubscription: async () => ({ route: 'self_managed', billingCountry: 'US' }) };
  const provider = { startPayment: async () => ({ publishableKey: 'pk', customerSessionClientSecret: 'secret' }) };
  const session = { id: 'l', userId: 'u', connectionId: 'c', jobId: 'j', jobName: 'é "x"', finishedAt: null };
  const repository = {
    id: 'r',
    userId: 'u',
    worm: true,
    siteCode: 's',
    storageClusterCode: 'k',
    connectionType: 'restic',
  };

  const lane = (Jwt, Checkouts, SupportLogs, Repositories) => {
    const jwt = new Jwt(keys);
    return {
      checkouts: new Checkouts(nothing, {}, customers, subscriptions, provider, {}, {}, jwt),
      supportLogs: new SupportLogs({ getById: async () => session }, jwt, nothing),
      repositories: new Repositories(
        ...[jwt, { find: async () => repository }, nothing, {}],
        ...[{ getSite: () => ({ code: 's', rest_url: 'https://rest.example' }) }, nothing, {}],
      ),
    };
  };
  const lanes = [
    lane(OriginalJwt, OriginalCheckouts, OriginalSupportLogs, OriginalRepositories),
    lane(JwtRepository, BillingCheckoutService, SupportLogService, RepositoryService),
  ];
  const confirmationOf = async ({ checkouts }) => {
    const { form } = await checkouts.startPaymentMethod(auth);
    return new URL(form.ipConfirmationUrl).searchParams.get('token');
  };

  beforeAll(() => Object.assign(apiEnv, { SUPPORT_LOGS_URL: 'https://logs.example' }));
  beforeEach(() => jest.setSystemTime(NOW));

  it('says the same in the token for support logs', async () => {
    const [expected, actual] = await Promise.all(lanes.map(({ supportLogs }) => supportLogs.refreshToken(auth, 'l')));
    expect(JSON.stringify({ ...actual, token: contentsOf(actual.token) })).toBe(
      JSON.stringify({ ...expected, token: contentsOf(expected.token) }),
    );
  });

  it('says the same in the address of a repository', async () => {
    const [expected, actual] = await Promise.all(lanes.map(({ repositories }) => repositories.createUrl(auth, 'r')));
    expect(new URL(actual.url.slice(5)).password.split('.')[1]).toBe(
      new URL(expected.url.slice(5)).password.split('.')[1],
    );
    expect(actual.url.replace(/:[^/]*@/, '@')).toBe(expected.url.replace(/:[^/]*@/, '@'));
  });

  it('says the same in the token that confirms an address', async () => {
    const [expected, actual] = await Promise.all(lanes.map((services) => confirmationOf(services)));
    expect(contentsOf(actual)).toBe(contentsOf(expected));
  });

  it('accepts and refuses the same confirmations, whoever signed them and whenever they come', async () => {
    const [mine, theirs] = await Promise.all(lanes.map((services) => confirmationOf(services)));
    const { token: foreign } = await lanes[1].supportLogs.refreshToken(auth, 'l');
    const [header, payload, signature] = mine.split('.');
    const unsigned = Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url');
    const tokens = [
      ...[mine, theirs, foreign, `${mine}A`, `${header}.${payload}.`, `${unsigned}.${payload}.`, '', '..'],
      ...[`${header}.${payload}.${signature.slice(0, -4)}AAAA`, `${unsigned}.${payload}.${signature}`, ` ${mine}`],
    ];
    const seen = new Set();
    for (const now of [NOW, NOW + 299, NOW + 300, NOW + HOUR - 701, NOW + HOUR - 700, NOW + 2 * HOUR, NOW - HOUR]) {
      jest.setSystemTime(now);
      for (const [index, token] of tokens.entries()) {
        const outcomes = [];
        for (const { checkouts } of lanes) {
          updates.length = 0;
          outcomes.push([await settle(() => checkouts.confirmIp(token, '::1')), [...updates]]);
        }
        expect([now, index, outcomes[1]]).toStrictEqual([now, index, outcomes[0]]);
        seen.add(`${index} ${now - NOW} ${outcomes[0][1].length}`);
      }
    }
    expect([...seen]).toEqual(expect.arrayContaining(['0 0 1', '1 0 1', '2 0 0', '1 299 1', '0 7200000 0']));
  });
});

describe('emails of the user-facing services', () => {
  const { err: serialize } = createRequire(`${common}/index.js`)('pino').stdSerializers;
  // The frames of a stack differ. The bridge rebuilds an error of zod with other enumerable fields, which the parity
  // test of the telemetry crate compares, and makes a plain error of `ResendError`, which is not exported.
  const fieldsOf = (subject) => {
    if (!isError(subject)) {
      return subject;
    }
    const { stack, name, issues, type, ...fields } = JSON.parse(JSON.stringify(serialize(subject)));
    return { ...fields, type: type.replace('ZodRealError', 'ZodError').replace('ResendError', 'Error') };
  };
  const log = [];
  const record = (level) => (subject, message) => void log.push([level, message, fieldsOf(subject)]);
  const logger = { info: record('info'), warn: record('warn'), error: record('error') };
  let capture;
  let original;
  let ported;

  beforeAll(async () => {
    capture = await startCapture();
    Object.assign(process.env, {
      ...{ RESEND_API_KEY: 're_key', RESEND_API_URL: capture.origin, RESEND_MIN_REQUEST_INTERVAL_MS: '0' },
      ...{ OIDC_REDIRECT_URI: 'https://web.example/api/auth/oidc/callback' },
    });
    jest.resetModules();
    const { setLogSink } = await import('../../js/glue.mjs');
    setLogSink((level, _, message, fields) => log.push([level, message, fieldsOf(fields.err ?? fields)]));
    original = {
      ...(await import(`@ts-original${common}/email/email.repository.js`)),
      ...(await import('@oracle/services/api/family.service.ts')),
      ...(await import('@oracle/services/api/backupNotification.service.ts')),
    };
    ported = {
      ...(await import(`${common}/email/email.repository.js`)),
      ...(await import('src/services/api/family.service.js')),
      ...(await import('src/services/api/backupNotification.service.js')),
    };
  });

  afterAll(() => capture.close());

  const invite = { id: 'i', email: 'x', createdAt: new Date(0), expiresAt: new Date(1), emailSentAt: null };
  const recipient = {
    ...{ repositoryName: 'Photos & <b>', connectionName: '"NAS"', email: 'ada@futo.org', disabled: false },
    ...{ onSuccess: true, onWarning: true, onFailure: true, frequency: 'every', onOverdue: true },
  };
  const LIMITED = { status: 429, headers: { 'retry-after': '0' }, body: { message: 'slow down' } };
  const answers = {
    accepted: { body: { id: 'email_1' } },
    'limited once': (_, index) => (index === 0 ? LIMITED : { body: { id: 'x' } }),
    'always limited': LIMITED,
    refused: { status: 422, body: { message: 'bad address' } },
    'without an id': { body: {} },
    'broken off': { body: { id: 'email_1' }, ending: 'broken' },
    dropped: 'drop',
  };

  const run = async (classes, answer, work) => {
    capture.requests.length = 0;
    capture.respond = typeof answer === 'function' ? answer : () => answer;
    log.length = 0;
    const email = new classes.EmailRepository(logger);
    const accounts = {
      getOrCreateMembership: async () => ({ billingAccountId: 'a', ownerId: 'u' }),
      getMembers: async () => [],
      withTransaction: async () => invite,
      markInviteEmailSent: async () => log.push('marked'),
    };
    const services = {
      families: new classes.FamilyService(accounts, {}, {}, { randomHex: () => 'token' }, email, logger),
      notifications: new classes.BackupNotificationService(
        ...[{ getRecipient: async () => recipient }, {}, { reasons: async () => [] }, email, logger],
      ),
    };
    const outcome = await settle(() => work(services));
    return { outcome, requests: [...capture.requests], log: [...log] };
  };

  const works = {
    'a family invite': ({ families }) => families.invite(auth, { email: 'Friend@Futo.org' }),
    'a finished backup': ({ notifications }) =>
      notifications.notifyBackupEnd({
        ...{ repositoryId: 'r', status: 'complete', previousStatus: 'failed', missedBackupAnnounced: true },
        ...{ finishedAt: new Date(NOW), durationMs: 5_400_000 },
      }),
  };
  const cases = Object.entries(works).flatMap(([name, work]) =>
    Object.entries(answers).map(([answerName, answer]) => [name, answerName, work, answer]),
  );

  it.each(cases)('sends the same requests and log records for %s that is %s', async (_, __, work, answer) => {
    const expected = await run(original, answer, work);
    expect(await run(ported, answer, work)).toStrictEqual(expected);
    expect(expected.requests.length).toBeGreaterThan(0);
  });
});
