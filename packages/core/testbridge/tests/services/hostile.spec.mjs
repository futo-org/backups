import { signUnsubscribeToken } from '@common/server/email';
import { apiEnv } from '@oracle/env.api.ts';
import { env } from '@oracle/env.ts';
import { AnnouncementService as OriginalAnnouncements } from '@oracle/services/api/announcement.service.ts';
import { AuthService as OriginalAuth } from '@oracle/services/api/auth.service.ts';
import { BackupNotificationService as OriginalNotifications } from '@oracle/services/api/backupNotification.service.ts';
import { BillingCheckoutService as OriginalCheckouts } from '@oracle/services/api/billingCheckout.service.ts';
import { EmailPreferencesService as OriginalPreferences } from '@oracle/services/api/emailPreferences.service.ts';
import { FamilyService as OriginalFamilies } from '@oracle/services/api/family.service.ts';
import { MetaService as OriginalMeta } from '@oracle/services/api/meta.service.ts';
import { RepositoryService as OriginalRepositories } from '@oracle/services/api/repository.service.ts';
import { SupportLogService as OriginalSupportLogs } from '@oracle/services/api/supportLog.service.ts';
import { createHmac } from 'node:crypto';
import { SupportLogSessionStatsRequestDto } from 'src/dto/api/supportLog.dto.js';
import { AnnouncementService } from 'src/services/api/announcement.service.js';
import { AuthService } from 'src/services/api/auth.service.js';
import { BackupNotificationService } from 'src/services/api/backupNotification.service.js';
import { BillingCheckoutService } from 'src/services/api/billingCheckout.service.js';
import { EmailPreferencesService } from 'src/services/api/emailPreferences.service.js';
import { FamilyService } from 'src/services/api/family.service.js';
import { MetaService } from 'src/services/api/meta.service.js';
import { RepositoryService } from 'src/services/api/repository.service.js';
import { SupportLogService } from 'src/services/api/supportLog.service.js';
import { stopDate } from '../../js/clock.mjs';
import { portrait, settle } from '../../js/outcome.mjs';
import { randomSource } from '../../js/random.mjs';

const ROUNDS = Number(process.env.HOSTILE_ROUNDS ?? 3000);
const NOW = Date.UTC(2026, 6, 31, 12, 34, 56, 789);
const WEBHOOK_SECRET = 'whsec_c2VjcmV0IGtleSBvZiB0aGUgd2ViaG9vaw==';
const CHARACTERS = [
  ...'aZ09 \t\n\r\v\f=;,:%"\'\\/?#@&+.-_[]{}<>|^`~!$()*',
  ...['\u0000', '\u001F', '\u007F', '\u0085', '\u00A0', '\u1680', '\u180E', '\u200B', '\u2003', '\u2028', '\u202F'],
  ...['\u205F', '\u3000', '\uFEFF', '\uFFFD', 'é', 'ß', 'İ', 'ı', 'ŉ', 'Σ', 'ς', 'ΑΣ', 'ﬁ', 'Ǆ', '\u0301', '\u{1F600}'],
  ...['%41', '%2F', '%zz', '%', '%C3%A9', '%E2%82', '%00', '%0A', '%25', '..', '//', '&#', '__proto__', '\u00FF'],
];

const initial = [{ ...env }, { ...apiEnv }];
beforeAll(() => stopDate(NOW));
afterAll(() => {
  Object.assign(env, initial[0]);
  Object.assign(apiEnv, initial[1]);
});

const hostile = (random, longest = 8) => random.list(longest, () => random.pick(CHARACTERS)).join('');

// Calls whose answer no scenario needs.
const SILENT = [
  ...['activate', 'addContext', 'assignContext', 'create', 'createTaxEvidence', 'ensureEnabled', 'error', 'info'],
  ...['markInviteEmailSent', 'send', 'setErrorCause', 'touchLastSeen', 'warn'],
];

const observe = async (Service, { names, answers, run }) => {
  const log = [];
  const dependencies = names.map((name) => {
    const methods = Object.keys(answers).filter((key) => key.startsWith(`${name}.`));
    const answered = (method) => answers[`${name}.${method}`] ?? (() => {});
    return Object.fromEntries(
      [...SILENT, ...methods.map((key) => key.slice(name.length + 1))].map((method) => [
        method,
        (...parameters) => {
          log.push([`${name}.${method}`, portrait(parameters.filter((value) => value !== undefined))]);
          return answered(method)(...parameters);
        },
      ]),
    );
  });
  const outcome = await settle(() => run(new Service(...dependencies)));
  return { outcome, log };
};

const compare = (label, [Original, Ported], scenario, { rounds = ROUNDS, returning = 0.02 } = {}) => {
  it(`${label} for ${rounds} hostile inputs`, async () => {
    expect(Ported).not.toBe(Original);
    let returned = 0;
    for (let seed = 0; seed < rounds; seed++) {
      const [expected, actual] = [
        await observe(Original, scenario(randomSource(seed))),
        await observe(Ported, scenario(randomSource(seed))),
      ];
      const { input } = scenario(randomSource(seed));
      expect([seed, input, actual]).toStrictEqual([seed, input, expected]);
      expect(JSON.stringify(actual.outcome)).toBe(JSON.stringify(expected.outcome));
      returned += Object.hasOwn(expected.outcome, 'returned') ? 1 : 0;
    }
    expect(returned).toBeGreaterThanOrEqual(rounds * returning);
  }, 300_000);
};

const AUTH = [
  ...['logger', 'oidc', 'user', 'crypto', 'session', 'wideContext', 'connection', 'ticket', 'repository', 'apiTokens'],
];
const auth = {
  ...{ id: 'u', name: 'Ada', email: 'ada@futo.org', sessionId: 's', apiTokenId: null, scopes: null },
  ...{ connectionId: 'c', features: { billing: true } },
};

describe('AuthService reads requests like the original', () => {
  const services = [OriginalAuth, AuthService];
  const cookieHeader = (random, names) => {
    const { pick, next } = random;
    const name = () => (next() < 0.8 ? `yucca-${pick(names)}` : hostile(random, 3));
    const pair = () => `${pick(['', ' ', '\t', '\u00A0', ''])}${name()}${pick(['=', '=', '=', ' =', '==', ''])}`;
    return random.list(5, () => `${pair()}${hostile(random)}`).join(pick([';', '; ', ',', ';;']));
  };

  compare('finds cookies', services, (random) => {
    const cookie = cookieHeader(random, ['ticket-token', 'access-token', 'Ticket-token']);
    const ticket = { id: 'x', token: 't', userId: 'u', action: 'repository.delete' };
    return {
      ...{ names: AUTH, input: cookie, answers: { 'ticket.spend': async () => ticket } },
      run: (service) => service.spendTicket('repository.delete', { repositoryId: 'r' }, 'x', { cookie }),
    };
  });

  compare('finds bearer tokens', services, (random) => {
    const { pick } = random;
    const scheme = pick(['Bearer', 'Bearer', 'bearer', 'BEARER', 'Beaſer', ' Bearer', 'Basic']);
    const gap = pick([' ', ' ', '\t \u00A0', '\uFEFF', '\u180E', '\u0085', hostile(random, 3)]);
    const authorization = `${scheme}${gap}${pick(['', 'fbt_', 'fbt_'])}${hostile(random, 3)}`;
    return {
      ...{ names: AUTH, input: authorization, answers: { 'apiTokens.authenticate': async () => auth } },
      run: (service) => service.authenticate({ authorization, cookie: 'yucca-access-token=' }, '::1'),
    };
  });

  const original = (random, path) => {
    const { pick, next, list } = random;
    const name = () => pick(['state', 'code', 'error', 'error_description', '%73tate', 'State', 'state[]', 'x']);
    const parameter = () => `${name()}${pick(['=', '=', '=', ''])}${next() < 0.6 ? pick(['s', '1']) : hostile(random)}`;
    const start = next() < 0.85 ? path : hostile(random, 4);
    if (next() < 0.2) {
      return `${start}?${pick(['state=s&code=1', 'code=1&state=s', 'state=s&code=1&state=x', 'state=%73&code=+'])}`;
    }
    return `${start}${pick(['?', '?', '?', '#', ''])}${list(5, parameter).join(pick(['&', '&', ';', '&&']))}`;
  };

  compare('reads the callback of a sign-in', services, (random) => {
    const { pick, next } = random;
    const request = {
      originalUrl: original(random, '/api/auth/oidc/callback'),
      headers: {
        cookie: [
          `yucca-oidc-state=${next() < 0.7 ? pick(['s', '1']) : hostile(random)}`,
          `yucca-oidc-code-verifier=${pick(['v', 'v', 'v', '', ' '])}`,
          `yucca-redirect-path=${next() < 0.5 ? '/' : ''}${hostile(random)}`,
          `yucca-invite-code=${hostile(random, 4)}`,
        ].join('; '),
      },
    };
    apiEnv.OIDC_REDIRECT_URI = pick(['https://web.example/api/auth/oidc/callback', 'http://ä.example:80/x?y#z']);
    return {
      ...{ names: AUTH, input: request },
      answers: {
        'crypto.randomHex': () => 'random',
        'oidc.callback': async () => ({ sub: 's', email: 'a@b.c' }),
        'user.withRegistration': async () => ({ id: 'u', disabled: false }),
      },
      run: (service) => service.oidcCallback(request),
    };
  });

  compare('reads the callback of a ticket', services, (random) => {
    const request = { originalUrl: original(random, '/api/auth/ticket/callback'), headers: {} };
    const ticket = { id: 't', token: 'token', oidcCodeVerifier: 'v', userId: 'u', createdAt: new Date(NOW) };
    return {
      ...{ names: AUTH, input: request },
      answers: {
        'oidc.callbackTicket': async () => ({ claims: { sub: 's', auth_time: NOW }, accessToken: 'a' }),
        'oidc.revoke': async () => {},
        'ticket.getPending': async () => ticket,
        'user.getBySub': async () => ({ id: 'u', disabled: false }),
      },
      run: (service) => service.ticketCallback(request),
    };
  });

  const registration = (random) => ({
    allowlist: {
      getByEmail: async (email) => {
        random.log.push(['getByEmail', email]);
        return undefined;
      },
      consumeInviteCode: async (code) => {
        random.log.push(['consumeInviteCode', code]);
        return undefined;
      },
    },
    billingAccount: { getOrCreateMembership: async () => ({}) },
    discord: {},
    inviteCode: { claim: async () => undefined },
    user: {
      getBySub: async () => undefined,
      create: async (user) => {
        random.log.push(['create', user]);
        return { id: 'u', ...user, disabled: false, createdAt: new Date(0), deletionRequestedAt: null };
      },
    },
  });

  compare('names and invites new users', services, (random) => {
    const { pick, next } = random;
    const word = () => pick([undefined, null, 5, '', hostile(random), hostile(random, 3)]);
    const claims = { sub: hostile(random), name: word(), given_name: word(), family_name: word() };
    claims.email = next() < 0.95 ? hostile(random) : pick([null, 7, ['a']]);
    const code = hostile(random);
    const log = [];
    return {
      ...{ names: AUTH, input: [claims, code] },
      answers: {
        'user.withRegistration': (_sub, register) => register(registration({ ...random, log })),
      },
      run: async (service) => ({ user: await service.getOrCreateUser(claims, code), log }),
    };
  });

  compare('names the connections of devices', services, (random) => {
    const { pick, next } = random;
    const type = next() < 0.6 ? pick(['immich', 'restic']) : hostile(random, 2);
    const input = { deviceCode: 'd', connectionType: type, connectionName: hostile(random) };
    return {
      ...{ names: AUTH, input },
      answers: {
        'connection.create': async () => ({ id: 'c' }),
        'connection.getByUserTypeClientName': async () => undefined,
        'connection.getOrCreateDefault': async () => ({ id: 'default' }),
        'crypto.randomHex': () => 'random',
        'oidc.pollDeviceCode': async () => ({ status: 'complete', claims: { sub: 's', email: 'e' } }),
        'user.getFeatureOverrides': async () => [{ flag: 'connection-restic', value: true }],
        'user.getTestingGroupScopes': async () => [],
        'user.withRegistration': async () => ({ id: 'u', disabled: false }),
      },
      run: (service) => service.oidcDeviceToken(input, { ip: hostile(random), userAgent: null }),
    };
  });
});

describe('EmailPreferencesService reads tokens and webhooks like the original', () => {
  const services = [OriginalPreferences, EmailPreferencesService];
  const names = ['suppressions', 'logger'];
  const mutate = (random, text) => {
    const { pick, next } = random;
    const at = Math.floor(next() * (text.length + 1));
    return pick([
      ...[text, text, `${text.slice(0, at)}${pick(CHARACTERS)}${text.slice(at)}`, text.slice(0, at), text.slice(at)],
      ...[`${text}=`, `${text}==`, text.replaceAll('-', '+').replaceAll('_', '/'), `${text}.${text}`],
    ]);
  };

  compare('reads unsubscribe tokens', services, (random) => {
    Object.assign(env, { EMAIL_UNSUBSCRIBE_SECRET: 'secret' });
    const token = mutate(random, signUnsubscribeToken(hostile(random), random.pick(['secret', 'secret', 'other'])));
    return {
      ...{ names, input: token, answers: { 'suppressions.reasons': async () => ['bounced'] } },
      run: (service) => service.getSubscription(token),
    };
  });

  const anything = (random, depth = 0) => {
    const { pick, list } = random;
    const leaves = [null, true, 0, -0, 1e400, 'x', '', [], {}, 'Permanent', 1.5];
    return pick([
      ...leaves,
      ...(depth > 2 ? [] : [list(3, () => anything(random, depth + 1)), { a: anything(random, depth + 1) }]),
    ]);
  };

  compare('reads webhooks', services, (random) => {
    Object.assign(apiEnv, { RESEND_WEBHOOK_SECRET: WEBHOOK_SECRET });
    const { pick, next, list } = random;
    const usual = (value) => (next() < 0.9 ? value : anything(random));
    const event = usual({
      type: usual(pick(['email.complained', 'email.bounced', 'email.bounced', 'toString'])),
      data: usual({
        to: usual(list(3, () => usual(hostile(random)))),
        bounce: usual({ type: usual('Permanent'), message: usual(hostile(random)), extra: 1 }),
        extra: anything(random),
      }),
    });
    const text = JSON.stringify(event);
    const bytes = pick([
      ...Array.from({ length: 8 }, () => Buffer.from(text)),
      ...[Buffer.from(`\uFEFF${text}`), Buffer.from(` \n${text}\t `), Buffer.from(`${text}x`), Buffer.alloc(0)],
      ...[Buffer.from(text.slice(0, -2)), Buffer.from(text.replace('email', '\u00FF'), 'latin1')],
      Buffer.concat([
        Buffer.from(text.slice(0, 12)),
        Buffer.from([0xe2, 0x82, 0xf0, 0x9f]),
        Buffer.from(text.slice(12)),
      ]),
      Buffer.from(text.replace('"data":', '"data":{"to":["first"]},"__proto__":{"x":1},"data":')),
    ]);
    const headers = { id: pick(['msg', 'msg', hostile(random)]) };
    const seconds = Math.floor(NOW / 1000);
    headers.timestamp = pick([
      ...Array.from({ length: 8 }, () => `${seconds}`),
      ...[
        `${seconds - 300}`,
        `${seconds + 301}`,
        `${seconds}.9`,
        ` ${seconds} `,
        `${seconds}e0`,
        `0x${seconds.toString(16)}`,
      ],
      ...['', 'NaN', undefined],
    ]);
    const signature = createHmac('sha256', Buffer.from(WEBHOOK_SECRET.slice(6), 'base64'))
      .update(`${headers.id}.${headers.timestamp}.`)
      .update(bytes)
      .digest('base64');
    headers.signature = pick([
      ...Array.from({ length: 8 }, () => `v1,${signature}`),
      ...[`v1,${signature.slice(0, -1)}`, `v2,${signature}`, `v1,${signature},x`, `  v1,${signature}`, `v1`, ''],
      ...[`v1,x v1,${signature} v1,y`, `v1,${signature}\n`, `V1,${signature}`, `v1,${signature.replace('=', '')}`],
    ]);
    return {
      ...{ names, input: [headers, text], answers: { 'suppressions.add': async () => {} } },
      run: (service) => service.handleResendWebhook(headers, bytes),
    };
  });
});

describe('the other user-facing services read odd input like the original', () => {
  compare('FamilyService compares addresses', [OriginalFamilies, FamilyService], (random) => {
    const email = hostile(random);
    const others = [email.toUpperCase(), email.toLowerCase(), `${email}x`, hostile(random)];
    const member = { id: 'm', name: 'M', email: random.pick(others), joinedAt: new Date(0), billableBytes: null };
    const invite = { id: 'i', email, createdAt: new Date(0), expiresAt: new Date(0), emailSentAt: null };
    return {
      names: ['billingAccounts', 'checkouts', 'database', 'crypto', 'email', 'logger'],
      input: [email, member.email],
      answers: {
        'billingAccounts.getOrCreateMembership': async () => ({ billingAccountId: 'a', ownerId: 'u' }),
        'billingAccounts.getMembers': async () => [member],
        'billingAccounts.withTransaction': async () => invite,
        'crypto.randomHex': () => hostile(random),
        'email.isEnabled': () => true,
        'email.send': async () => {},
        'billingAccounts.markInviteEmailSent': async () => {},
      },
      run: (service) => service.invite({ ...auth, name: hostile(random) }, { email }),
    };
  });

  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const codes = [...letters].flatMap((first) => [...letters].map((second) => `${first}${second}`));
  const country = (random) =>
    random.next() < 0.97 ? random.pick(codes) : random.pick(['us', 'usa', '', 'U1', '001', 'é']);

  const CHECKOUT = [
    ...['billing', 'billingSubscriptions', 'customers', 'subscriptions', 'provider', 'users', 'database', 'jwt'],
  ];
  compare(
    'BillingCheckoutService names countries',
    [OriginalCheckouts, BillingCheckoutService],
    (random) => {
      const { pick, next } = random;
      const paid = next() < 0.6 ? 'US' : country(random);
      env.BILLING_SELF_MANAGED_COUNTRIES = pick([['US'], ['US', 'FR', 'DE', 'KP'], []]);
      const card = { billingCountry: country(random), billingPostcode: null, cardCountry: country(random) };
      return {
        ...{ names: CHECKOUT, input: [paid, card] },
        answers: {
          'billing.getPayerId': async () => 'u',
          'customers.getCustomerByUser': async () => ({ id: 'c', providerCustomerId: 'cus', confirmedIp: null }),
          'customers.getOpenCheckouts': async () => [],
          'database.withLock': (_lock, _key, work) => work(),
          'provider.listSubscriptions': async () => [],
          'provider.pay': async () => ({ status: 'requires_action', providerSubscriptionId: 's', clientSecret: 'x' }),
          'provider.readCard': async () => card,
          'subscriptions.getLatestSubscription': async () => undefined,
          'users.getById': async () => ({ id: 'u', sub: 's', name: 'n', email: 'e' }),
        },
        run: (service) => service.pay({ ...auth, connectionId: null }, { country: paid, confirmationToken: 't' }, null),
      };
    },
    { returning: 0 },
  );

  compare('RepositoryService builds addresses', [OriginalRepositories, RepositoryService], (random) => {
    const { pick } = random;
    const base = ['https://rest.example', 'http://REST.example:80/a/../b?c#d', 'https://é.example', 'x:y', 'file:///a'];
    const url = pick([...base, ...base, `https://${hostile(random, 3)}`, hostile(random)]);
    const repository = { id: hostile(random), userId: 'u', worm: true, siteCode: 's', storageClusterCode: 'c' };
    return {
      names: ['jwt', 'repositories', 'wideContext', 'connection', 'topology', 'billing', 'schedules'],
      input: [url, repository.id],
      answers: {
        'billing.ensureBackupAllowed': async () => {},
        'jwt.sign': () => hostile(random),
        'repositories.find': async () => ({ ...repository, connectionType: 'immich' }),
        'topology.getSite': () => ({ code: 's', rest_url: url }),
      },
      run: (service) => service.createUrl(auth, 'r'),
    };
  });

  compare('BackupNotificationService writes emails', [OriginalNotifications, BackupNotificationService], (random) => {
    const { pick, next } = random;
    const sizes = [1e3, 6e4, 3.6e6, 8.64e7, 3e9, 1e12, Number.MAX_SAFE_INTEGER];
    const status = pick(['complete', 'warn', 'failed']);
    const backup = {
      ...{ repositoryId: 'r', status, previousStatus: pick([undefined, 'warn', 'complete']) },
      ...{ missedBackupAnnounced: next() < 0.5, finishedAt: new Date(Math.floor((next() - 0.2) * 1e13)) },
      durationMs: Math.floor(next() * pick(sizes)) + pick([0, 0.5]),
    };
    apiEnv.OIDC_REDIRECT_URI = pick(['https://web.example/x', 'http://[::1]:5173/x', 'x:y', 'nowhere']);
    const recipient = {
      ...{ repositoryName: hostile(random), connectionName: hostile(random), email: 'e', disabled: false },
      ...{ onSuccess: null, onWarning: null, onFailure: true, frequency: null, onOverdue: true },
    };
    return {
      names: ['notifications', 'connections', 'suppressions', 'email', 'logger'],
      input: backup,
      answers: {
        'email.isEnabled': () => true,
        'notifications.getRecipient': async () => recipient,
        'suppressions.reasons': async () => ['unsubscribed'],
      },
      run: (service) => service.notifyBackupEnd(backup),
    };
  });

  compare('SupportLogService reads times', [OriginalSupportLogs, SupportLogService], (random) => {
    const { pick, next } = random;
    const two = (limit) => String(Math.floor(next() * limit)).padStart(2, '0');
    const day = `${pick(['2026', '2024', '0000', '9999', '1900'])}-${two(13)}-${two(32)}`;
    const fraction = pick(['', '.1', '.123456789', '.999999', '.0000000000001', ':60']);
    const lastBatchAt = `${day}T${two(25)}:${two(60)}${pick([`:${two(61)}`, ''])}${fraction}${pick(['Z', '+02:00', '-23:59', `+${two(24)}:${two(60)}`, '+0200', ''])}`;
    apiEnv.SUPPORT_LOGS_URL = 'https://logs.example';
    const report = { ...{ reportId: 'a0000000-0000-4000-8000-000000000000', lines: 1, bytes: 2 }, batches: 3 };
    return {
      ...{ names: ['sessions', 'jwt', 'wideContext'], input: lastBatchAt },
      answers: { 'sessions.addStats': async () => 'applied' },
      run: (service) => {
        const dto = SupportLogSessionStatsRequestDto.schema.parse({ ...report, droppedLines: 0, lastBatchAt });
        return service.recordStats('id', dto);
      },
    };
  });

  compare(
    'MetaService spreads stored settings',
    [OriginalMeta, MetaService],
    (random) => {
      const { pick } = random;
      const value = () => pick([null, 0, 1, true, false, '', 'ab', 'é\u{1F600}b', [], [1, [2]], {}, { x: null, 1: 2 }]);
      const stored = { global: value(), 'site:s': value(), 'cluster:c': value() };
      const site = { code: 's', display_name: 'S', description: '', rest_url: 'x', default_cluster: 'c' };
      return {
        ...{ names: ['topology', 'settings'], input: stored },
        answers: {
          'settings.getAll': async () => stored,
          'topology.get': () => ({
            default_site: 's',
            sites: [{ ...site, clusters: [{ code: 'c', display_name: '' }] }],
          }),
        },
        // Rust text cannot hold half of a surrogate pair.
        run: async (service) =>
          JSON.parse(JSON.stringify(await service.getMeta()), (_, item) => item?.toWellFormed?.() ?? item),
      };
    },
    { rounds: 500 },
  );

  compare(
    'AnnouncementService sorts announcements',
    [OriginalAnnouncements, AnnouncementService],
    (random) => {
      const { list, pick } = random;
      const severity = () => pick(['info', 'success', 'warning', 'danger']);
      const rows = list(60, () => ({ id: hostile(random, 3), severity: severity(), linkLabel: null, linkUrl: null }));
      return {
        ...{ names: ['announcements'], input: rows, answers: { 'announcements.listActiveFor': async () => rows } },
        run: async (service) =>
          (await service.list(undefined, { app: 'web' })).items.map(({ id, severity }) => [id, severity]),
      };
    },
    { rounds: 300 },
  );
});
