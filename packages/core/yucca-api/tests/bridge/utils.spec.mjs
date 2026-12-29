import { schemaFromCode } from '@immich/sql-tools';
import { jest } from '@jest/globals';
import * as constants from '@oracle/constants.ts';
import * as apiPagination from '@oracle/dto/api/pagination.dto.ts';
import * as pagination from '@oracle/dto/pagination.dto.ts';
import * as enums from '@oracle/enum.ts';
import * as providers from '@oracle/repositories/billingProvider.repository.ts';
import * as schemaEnums from '@oracle/schema/enum.ts';
import '@oracle/schema/index.ts';
import * as schedules from '@oracle/utils/backupSchedule.ts';
import * as country from '@oracle/utils/country.ts';
import * as originalExceptions from '@oracle/utils/exceptions.ts';
import * as settings from '@oracle/utils/settings.ts';
import * as storageCredit from '@oracle/utils/storageCredit.ts';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import { env } from 'src/env.js';
import Stripe from 'stripe';
import { moduleFunction } from '../../../testbridge/js/glue.mjs';
import { randomSource } from '../../../testbridge/js/random.mjs';
import { safeParse } from './rust.mjs';

const ROUNDS = 500;
const NOW = Date.UTC(2026, 6, 15, 12, 30, 0, 250);
const UTILS = [
  ...['apiToken', 'backupSchedule', 'billing', 'chunked', 'clerkImport', 'connectionsMath', 'country', 'database'],
  ...['email', 'entitlement', 'exceptions', 'invite-code', 'invite-token', 'pagination', 'redirect', 'repository'],
  ...['settings', 'storageCredit', 'stripe', 'subRemap', 'svix', 'usageMath'],
];
const NOT_COMPARED = {
  database: ['getKyselyConfig', 'getKyselyConnectionParameters'],
  exceptions: Object.keys(originalExceptions).filter((name) => name.endsWith('Exception')),
};

const { ApiTokenScope } = enums;
const { BackupStatus, BillingInactiveReason, BillingStatus, TicketAction } = schemaEnums;
const { next, pick, list, partial } = randomSource(20_260_715);
const times = (count, make) => Array.from({ length: count }, (_, index) => [].concat(make(index)));
const each = (values) => values.map((value) => [value]);
const chance = (probability) => next() < probability;
const nullable = (make) => (chance(0.3) ? null : make());
const dayFrom = (days) => new Date(NOW + Math.round(days * 4) * 21_600_000);
const near = () => dayFrom(next() * 20 - 10);

// cron does not export this class, so no caller can tell it from an Error and the bridge cannot build one.
const classOf = ({ constructor: { name } }) => (name === 'CronError' ? 'Error' : name);

const describeError = (error) => ({
  thrown: [classOf(error), error.name, error.message, error.code, error.getStatus?.(), error.getResponse?.()],
});

const settle = async (work) => {
  try {
    return await work();
  } catch (error) {
    return describeError(error);
  }
};

const comparable = (value) => {
  if (value instanceof Error) {
    return describeError(value);
  }
  return typeof value?.next === 'function' ? [...value] : value;
};

const TEXTS = ['', ' ', '0', '-1', '1.5', '007', 'NaN', '1e3', '0x1f', 'text', 'é', '😀x', 'a:b', '10abc', '\u00A07'];
const NUMBERS = [
  ...[0, -0, 1, -1, 0.5, 1.5, 2.5, 999, 999.5, 1000, 1005, 1_234_567, 123_456_789_012, 1e15, 1e18, 1e21, 1e-7],
  ...[0.1 + 0.2, Number.MAX_SAFE_INTEGER, Number.MAX_VALUE, Infinity, -Infinity, Number.NaN],
];

const subscription = () => ({
  currentPeriodStart: near(),
  currentPeriodEnd: near(),
  cancelAt: nullable(near),
  endedAt: nullable(near),
  status: pick(Object.values(BillingStatus)),
  inactiveReason: nullable(() => pick(Object.values(BillingInactiveReason))),
});

const fullSubscription = () => ({
  id: 'subscription',
  userId: 'user',
  provider: 'stripe',
  providerSubscriptionId: 'sub_1',
  providerCustomerId: 'cus_1',
  route: 'self_managed',
  paymentFailing: false,
  createdAt: near(),
  updatedAt: near(),
  syncedAt: near(),
  ...subscription(),
});

const grant = () => ({
  endsAt: nullable(near),
  revokedAt: nullable(near),
  createdAt: near(),
  freeGigabytes: nullable(() => pick([0, 1, 1, 5, 100])),
  requiresSubscription: chance(0.5),
  keepMinimum: chance(0.5),
});

const entitlement = () => ({
  endsAt: nullable(near),
  ...partial({ freeGigabytes: pick([0, 1, 5.5]), keepMinimum: chance(0.5), minimumWaivedGigabytes: pick([0, 2]) }, 0.3),
});

const CRONS = [
  '0 3 * * *',
  '*/15 * * * *',
  '30 2 * * 0',
  '0 0 31 * *',
  '0 0 30 2 *',
  '15 10 * * 1-5',
  '@daily',
  '0 1 * * *',
];
const ZONES = ['UTC', 'Europe/Paris', 'America/New_York', 'Asia/Kolkata', 'Australia/Lord_Howe', 'Pacific/Apia'];
const schedule = () => ({ cron: pick(CRONS), timezone: pick(ZONES) });

const scheduled = () => ({
  schedules: list(3, () => ({ cron: pick(CRONS.filter((cron) => cron !== '0 0 30 2 *')), timezone: pick(ZONES) })),
  graceSeconds: pick([0, 60, 3600]),
  overdueGraceHours: pick([0, 24, 72]),
  scheduleUpdatedAt: near(),
  lastSuccessfulBackup: nullable(near),
  lastStarted: nullable(near),
  lastBackup: nullable(near),
  lastBackupStatus: nullable(() => pick(Object.values(BackupStatus))),
});

const BCRYPT = '$2b$10$abcdefghijklmnopqrstuv';
const zitadelUser = (index) => ({
  id: String(index),
  orgId: 'org',
  state: pick(['USER_STATE_ACTIVE', 'USER_STATE_INITIAL', 'USER_STATE_LOCKED']),
  email: pick(['', undefined, `${index}@example.com`, `${index}@example.com`]),
  emailVerified: chance(0.5),
  firstName: pick([undefined, 'Ada']),
  lastName: pick([undefined, 'Lovelace']),
  passwordHash: pick([undefined, '', BCRYPT, '$argon2id$v=19$x', '$argon2i$v=19$x', '$pbkdf2$x', '$$x', 'plain', '$x']),
  otpSecret: pick([undefined, '', 'SECRET']),
  idpLinks: pick([0, 1, 2]),
});

const exportedUser = (index) => ({
  userId: pick([String(index), '1']),
  ...partial({ state: 'USER_STATE_ACTIVE' }, 0.2),
  user: partial(
    {
      profile: partial({ firstName: pick([' Ada ', '\u200B', '', '\u2060\uFEFF']), lastName: 'L' }, 0.3),
      email: partial({ email: pick([' a@b.c ', '']), isEmailVerified: chance(0.5) }, 0.3),
      hashedPassword: partial({ value: pick([BCRYPT, ' ']) }, 0.3),
      otpCode: pick([' CODE ', '']),
    },
    0.3,
  ),
});

const zitadelExport = () => ({
  orgs: list(3, (index) => ({
    orgId: `org${index}`,
    ...partial({ humanUsers: list(4, exportedUser), userLinks: list(3, () => ({ userId: pick(['0', '1']) })) }, 0.1),
  })),
});

const SUBS = ['1', '2', '3', 'user_a', 'user_b', 'user_c'];
const mapping = () => ({ from: pick(SUBS), to: pick(SUBS) });
const subStore = (subs, log) => ({
  getAllSubs: async () => subs,
  updateSub: async (...parameters) => {
    log.push(parameters);
  },
});

const DAYS = ['2026-02-27', '2026-12-31', '2028-02-28', '2026-07-15', '1969-12-30', 'nonsense', '2026-02-30', ''];
const usageDay = () => ({
  megabyteMonths: pick([0, 1, 2.4, 1000, 41_984]),
  ...partial({ entitled: chance(0.8), funded: pick([null, 0, 1000, 41_984, 125_952, 200_000]) }, 0.2),
});

const creditPeriod = () => ({
  periodStart: near(),
  periodEnd: pick([near(), dayFrom(next() * 40)]),
  anchorDay: pick([1, 28, 31]),
});
const byteDays = () => pick(['0', '1', '9007199254740993', `${Math.floor(next() * 1e9)}000000`, '-5000000', '1.5']);
const creditState = () => ({ byteDays: byteDays(), required: pick([0, 5e5, 7e5]), funded: pick([0, 1, 5e5, 7e5]) });
const creditAmount = () => pick([0, 1, 499_999, 500_000, 3_000_000, 0.5, Number.NaN]);

const stripeSubscription = () => ({
  id: 'sub_1',
  status: pick(['active', 'trialing', 'canceled']),
  pending_setup_intent: pick([null, 'seti_1', { id: 'seti_1' }]),
  metadata: pick([{}, { sub: '' }, { sub: 'user' }]),
  customer: pick(['cus_1', { id: 'cus_1', metadata: { sub: 'other' } }, { id: 'cus_1', deleted: true }]),
  items: { data: list(2, () => ({ price: { product: pick(['prod_1', { id: 'prod_1' }, { id: 'prod_2' }]) } })) },
});

const EVENTS = [
  ...['customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted'],
  ...['checkout.session.completed', 'invoice.created', 'invoice.updated', 'invoice.finalized', 'invoice.paid'],
  ...['invoice.finalization_failed', 'invoice.payment_failed', 'invoice.payment_action_required', 'invoice.deleted'],
  ...['invoice.marked_uncollectible', 'invoice.voided', 'invoice.upcoming', 'charge.refunded'],
];

const stripeEvent = (type) => ({
  type,
  data: {
    object: {
      id: 'object_1',
      ...partial({ subscription: pick([null, 'sub_1', { id: 'sub_2' }]) }, 0.2),
      ...partial({ last_finalization_error: pick([null, { message: 'No tax' }]) }, 0.2),
      ...partial(
        {
          parent: pick([null, {}, { subscription_details: null }, { subscription_details: { subscription: 'sub_3' } }]),
        },
        0.2,
      ),
    },
  },
});

const SVIX_SECRET = `whsec_${Buffer.from('signing secret').toString('base64')}`;
const signed = (body, { id = 'msg_1', timestamp = String(Math.floor(NOW / 1000)), secret = SVIX_SECRET } = {}) => {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const digest = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
  return { id, timestamp, signature: `v1,${digest}` };
};
const svixCases = () => {
  const body = '{"type":"é"}';
  const valid = signed(body);
  const at = (offset) => signed(body, { timestamp: String(Math.floor(NOW / 1000) + offset) });
  const headers = [
    ...[valid, at(-300), at(-299), at(-301), at(300), at(301), signed(body, { timestamp: 'soon' }), signed('other')],
    ...[
      {},
      { ...valid, id: undefined },
      { ...valid, signature: '' },
      { ...valid, signature: valid.signature.slice(3) },
    ],
    { ...valid, signature: `v2,x v1a,y ${valid.signature} v1,` },
    { ...valid, signature: valid.signature.replace('v1,', 'v2,') },
    { ...valid, signature: `${valid.signature},extra` },
    { ...valid, signature: valid.signature.replace(/=+$/, '') },
    { ...valid, signature: 'v1,????' },
  ];
  return headers.flatMap((header) =>
    [SVIX_SECRET, SVIX_SECRET.slice(6), 'whsec_', ''].map((secret) => [header, Buffer.from(body), secret]),
  );
};

const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const REGIONS = [
  ...LETTERS.flatMap((first) => LETTERS.map((second) => first + second)),
  ...['', 'us', 'uk', 'Fr', 'USA', 'U', '001', '419', '999', 'é', 'U1', ' US', 'US-x', 'latn', 'und', 'dd'],
];

const errorsWith = (fields) => Object.assign(new Error('failed'), fields);
const PROVIDER_ERRORS = Object.values(providers).filter((value) => value?.prototype instanceof Error);

const cases = {
  apiToken: {
    hasScope: () =>
      Object.values(ApiTokenScope).flatMap((required) => [
        [[], required],
        ...times(20, () => [list(4, () => pick([...Object.values(ApiTokenScope), 'bogus:write', ':write'])), required]),
      ]),
    normalizeScopes: () => times(100, () => [list(8, () => pick(Object.values(ApiTokenScope)))]),
    requireSession: () =>
      each([{ sessionId: 'session' }, { sessionId: '' }, {}].map((auth) => ({ userId: 'u', ...auth }))),
  },
  backupSchedule: {
    isValidSchedule: () =>
      [
        '* * * * *',
        '0 0 30 2 *',
        '61 * * * *',
        '',
        'x',
        '0 3 * * * *',
        '0 3 * *',
        '@weekly',
        '0 0 * * 7',
        '5-1 * * * *',
      ].flatMap((cron) =>
        ['UTC', 'europe/paris', 'Nowhere/City', '', 'EST', '+02:00'].map((timezone) => [{ cron, timezone }]),
      ),
    nextRunAfter: () => times(ROUNDS, () => [list(3, schedule), near()]),
    overdueReference: () => times(100, scheduled),
    overdueSince: () => times(ROUNDS, () => [scheduled(), near()]),
    overdueCause: () => times(ROUNDS, () => [scheduled(), { failed: pick([0, 2]), skipped: pick([0, 3]) }]),
    normalizeSchedules: () => times(ROUNDS, () => [list(6, schedule)]),
  },
  billing: {
    routeForCountry: () => each(['US', 'RU', 'FR', 'us', '']),
    isOpen: () => [[], ...times(50, fullSubscription)],
    isEndingPeriod: () =>
      times(ROUNDS, () => {
        const period = subscription();
        return [pick([period.currentPeriodStart, near()]), period];
      }),
    isChargeDue: () =>
      [0, 4199, 4200, 4201, Number.NaN].flatMap((amount) => [0, 1, 2, 3].map((carried) => [amount, carried])),
    isPaymentFailed: () => [[], ...times(100, fullSubscription)],
    isBillingRequired: () => [[], [new Date(0)], [new Date(NOW)], [new Date(NOW - 1)], [new Date(NOW + 1)]],
    estimateMonthlyCost: () => NUMBERS.flatMap((bytes) => ['6', '5.99', '0', 'x', ''].map((price) => [bytes, price])),
    hasActiveSubscription: () => [[], ...times(100, fullSubscription)],
    isBackupAllowed: () => [[], ...times(100, fullSubscription)],
    dueBillingReminder: () => times(ROUNDS, () => [dayFrom(next() * 20), dayFrom(-next() * 20), new Date(NOW)]),
  },
  chunked: {
    chunked: () => [
      [[]],
      [[1, 2, 3]],
      [[1, 2, 3], 2],
      [[1, 2, 3, 4], 2],
      [[{ a: 1 }], 1],
      [Array.from({ length: 5001 }, () => 0)],
    ],
  },
  clerkImport: {
    getPasswordHasher: () =>
      each(['', '$2a$', '$2b$x', '$2y$', '$2x$', '$argon2i$', '$argon2id$', '$argon2d$', ...TEXTS]),
    getPasswordHashes: () => times(100, () => [list(4, zitadelUser)]),
    parseZitadelExport: () => [
      ...each([null, {}, { orgs: 1 }, { orgs: [{}] }, { orgs: [{ orgId: 'a', humanUsers: [{ userId: '' }] }] }]),
      ...times(ROUNDS, () => [zitadelExport(), ...pick([[], [[]], [['org1']], [['org0', 'none']]])]),
    ],
    planClerkImport: () =>
      times(ROUNDS, () => [
        list(5, zitadelUser),
        list(4, (index) => ({ id: `user_${index}`, externalId: pick([null, '', '0', '1', '2']) })),
        ...pick([
          [],
          [{}],
          [
            {
              previousPasswordHashes: new Map([
                ['0', BCRYPT],
                ['1', undefined],
              ]),
            },
          ],
        ]),
      ]),
    runClerkImport: () => [],
    toClerkUserInput: () => times(ROUNDS, (index) => ({ ...zitadelUser(index), email: 'a@b.c' })),
  },
  connectionsMath: {
    evaluateConnectionsMath: () =>
      [
        '16',
        'cores',
        'max(1, cores/2)',
        'min(cores*2,16) - 1',
        '-cores',
        '1/0',
        '0/0',
        '1 2',
        '',
        '(',
        '2*(3+4)',
        'foo',
        '1.5',
        'max(1)',
      ].flatMap((expression) => [1, 8, 0, 3.5].map((cores) => [expression, cores])),
    isValidConnectionsMath: () =>
      each(['16', 'cores', 'max(1,2)', '', 'eval(1)', '1/0', '-1', '0', 'CORES', '1e3', ...TEXTS]),
  },
  country: {
    countryName: () => each(REGIONS),
    currentRegionCode: () => each(REGIONS),
    isCheckoutCountry: () => each(REGIONS),
  },
  database: {
    isUniqueViolation: () =>
      each([
        errorsWith({ code: '23505' }),
        errorsWith({ code: '23503' }),
        errorsWith({}),
        errorsWith({ code: 23_505 }),
      ]),
  },
  email: {
    formatEmailBytes: () => each([...NUMBERS, 0.01, 999_999, 999_995, 1e17, 12_345_678.9]),
    formatEmailCard: () =>
      each(
        ['visa', 'amex', 'eftpos_au', 'unknown', '', 'éclair', '😀', 'ß', 'cartes_bancaires'].map((brand) => ({
          brand,
          last4: '4242',
        })),
      ),
    formatEmailMoney: () =>
      ['usd', 'EUR', 'jpy', 'kwd', 'chf', 'xyz', 'us', '', 'u$d'].flatMap((currency) =>
        NUMBERS.map((amount) => [amount, currency]),
      ),
    formatEmailTimestamp: () => times(200, () => new Date(NOW + Math.round((next() - 0.5) * 1e13))),
  },
  entitlement: {
    allowancesAt: () => times(ROUNDS * 4, () => [list(5, grant), near()]),
    chargeableBytes: () => [[5], [5, null], ...times(ROUNDS, () => [pick([0, 1e9, 6e9, 1.5]), entitlement()])],
    entitlementAt: () => times(ROUNDS * 4, () => [list(5, grant), near()]),
    entitlementDuring: () => times(ROUNDS * 4, () => [list(5, grant), near(), near()]),
    entitlementEnd: () => times(ROUNDS, grant),
    isCovered: () => [
      [],
      [null],
      ...times(50, () => ({ ...entitlement(), ...partial({ overQuota: chance(0.5) }, 0.3) })),
    ],
    waivesMinimum: () => [[5], [5, null], ...times(ROUNDS, () => [pick([0, 1e9, 2e9, 6e9]), entitlement()])],
  },
  exceptions: {
    toHttpError: () =>
      each([new Error('plain'), new TypeError('typed'), ...PROVIDER_ERRORS.map((Kind) => new Kind('because'))]),
  },
  'invite-code': { generateInviteCode: () => [] },
  'invite-token': { generateInviteToken: () => [] },
  pagination: {
    resolveLimit: () => [[], ...each(TEXTS)],
    toCursorPage: () =>
      times(ROUNDS, () => [list(5, (id) => ({ id: String(id) })), pick([0, 1, 2, 5, Number.NaN]), (row) => row.id]),
  },
  redirect: { isInAppPath: () => each(['/', '/a', '//a', '', 'a', '/a\\b', '/\\a', '/a//b', 'https://x', ' /a']) },
  repository: {
    ensureOwned: () => [
      [undefined, 'me', 'id'],
      [{ userId: 'me', id: 'id' }, 'me', 'id'],
      [{ userId: 'you' }, 'me', 'id'],
    ],
  },
  settings: {
    parseSettingsScope: () =>
      each([
        'global',
        'site:a',
        'cluster:a-1',
        'site:',
        'site',
        'site:-a',
        'site:a:b',
        'Site:a',
        'site:A',
        'user:a',
        'global:a',
        '',
      ]).concat([64, 65].map((length) => [`site:${'a'.repeat(length)}`])),
  },
  storageCredit: {
    fundSubscription: () => times(ROUNDS, () => [creditAmount(), creditAmount(), creditAmount()]),
    measureCreditUsage: () =>
      times(ROUNDS * 4, () => [
        creditPeriod(),
        pick([undefined, creditState()]),
        pick([0, 1, 5e11, 1e12, Math.floor(next() * 1e14), -1e12, 0.5, Number.NaN, Infinity, 1e21]),
        creditAmount(),
      ]),
    newCreditPeriod: () =>
      times(ROUNDS, () => [new Date(Date.UTC(2026, 0, 1 + Math.floor(next() * 1500))), ...pick([[], [1], [30], [31]])]),
    periodDays: () => times(ROUNDS, creditPeriod),
    remainingCoverage: () => times(ROUNDS * 2, () => ({ ...creditPeriod(), ...creditState() })),
  },
  stripe: {
    checkoutSessionParams: () => [
      [{ providerCustomerId: 'cus_1', sub: 'user', country: 'FR', returnUrl: 'https://a.b/c' }, 'price_1'],
    ],
    createIdempotencyKey: () => [
      ['cancel', 'sub_1'],
      ['', ''],
      ['é', '😀'],
    ],
    declineReason: () =>
      each([undefined, null, {}, { message: '' }, { message: 'Declined' }].map((raw) => errorsWith({ raw }))),
    ensureConfirmationToken: () => each(['ctoken_1', 'ctoken_', 'pm_1', '']),
    fromUnix: () => each([0, 1.5, -1, 1_800_000_000]),
    idOf: () => each([undefined, null, 'id', '', { id: 'id' }]),
    isForProduct: () => times(100, () => [stripeSubscription(), 'prod_1']),
    isNotFound: () =>
      each([
        new Stripe.errors.StripeInvalidRequestError({ statusCode: 404, message: 'none' }),
        new Stripe.errors.StripeInvalidRequestError({ statusCode: 400, message: 'bad' }),
        errorsWith({ statusCode: 404 }),
      ]),
    metadataSubOf: () => times(100, stripeSubscription),
    subjectOf: () => EVENTS.flatMap((type) => times(20, () => stripeEvent(type))),
    subscriptionStatus: () => times(100, stripeSubscription),
    toBillingStatus: () =>
      each([
        'incomplete',
        'incomplete_expired',
        'trialing',
        'active',
        'past_due',
        'unpaid',
        'paused',
        'canceled',
        'new',
        '',
      ]),
  },
  subRemap: {
    parseSubMappings: () => [
      ...each([undefined, {}, [{}], [{ from: '', to: 1 }], [{ from: 'a', to: 'a' }]]),
      ...times(ROUNDS, () => [list(3, mapping)]),
    ],
    planSubRemap: () => times(ROUNDS, () => [list(4, mapping), list(5, () => pick(SUBS))]),
    remapSubs: () => [],
    reverseSubMappings: () => times(50, () => [list(3, mapping)]),
  },
  svix: { verifySvixSignature: svixCases },
  usageMath: {
    addUtcDays: () => DAYS.flatMap((day) => [0, 1, -1, 366].map((days) => [day, days])),
    amountForMegabyteMonths: () => NUMBERS.flatMap((usage) => ['0.0006', '1', '', 'x'].map((price) => [usage, price])),
    billedMegabyteMonths: () => times(ROUNDS, () => [list(5, usageDay), pick([0, 125_952, 10])]),
    chargedMegabyteMonths: () =>
      times(ROUNDS, () => [list(5, usageDay), pick([0, 125_952]), pick([null, 0, 300]), pick(['0.0006', '1', '0'])]),
    dayMegabyteMonths: () => each(NUMBERS),
    firstUsageDayFrom: () =>
      each([new Date(NOW), new Date(Date.UTC(2026, 11, 31)), new Date(Date.UTC(2026, 11, 31, 0, 0, 0, 1))]),
    formatUtcDay: () => each([new Date(NOW), new Date(0), new Date(Date.UTC(2026, 11, 31, 23, 59))]),
    pricePerMegabyteMonth: () => each(NUMBERS),
    startOfUtcDay: () => each(DAYS.filter((day) => !Number.isNaN(Date.parse(`${day}T00:00:00.000Z`)))),
    sumMegabyteMonths: () => times(ROUNDS, () => [list(5, usageDay)]),
    toMegabyteMonths: () => each([...NUMBERS, ...TEXTS, null, undefined, true]),
    toTerabyteMonths: () => each(NUMBERS),
    toUsageRecord: () =>
      times(20, () => ({
        id: 'record',
        billingSubscriptionId: 'subscription',
        day: near(),
        userIds: list(2, String),
        billableBytes: '5',
        megabyteMonths: pick([0, 5, '5', '9007199254740993', null]),
        reportedAt: nullable(near),
        entitled: chance(0.5),
        ...partial({ creditFunded: pick([null, '0', '500000', 5]) }, 0.3),
        extra: 'kept',
      })),
    toUtcDay: () => each([new Date(NOW), new Date(0), new Date(-1)]),
    utcDaysBetween: () => [
      ['2026-02-27', '2026-03-02'],
      ['2026-03-02', '2026-03-02'],
      ['2026-03-02', '2026-02-27'],
      ['x', '2026-03-01'],
    ],
  },
};

beforeAll(() => {
  jest.useFakeTimers({ now: NOW, toFake: ['Date'] });
  Object.assign(env, { BILLING_STARTS_AT: new Date(NOW), BILLING_SELF_MANAGED_COUNTRIES: ['US'] });
});
afterAll(() => jest.useRealTimers());

it('compares every util module', () => {
  const directory = new URL('../../../../yucca-api/src/utils/', import.meta.url);
  const modules = fs.readdirSync(directory).filter((name) => !name.endsWith('.spec.ts') && name.endsWith('.ts'));
  expect(modules.map((name) => name.replace('.ts', '')).sort()).toEqual([...UTILS, 'openapi', 'request'].sort());
});

describe.each(UTILS)('%s', (name) => {
  let original;
  let ported;

  beforeAll(async () => {
    original = await import(`@oracle/utils/${name}.ts`);
    ported = await import(`src/utils/${name}.js`);
  });

  it('has cases for every function', () => {
    const functions = Object.keys(original).filter((key) => typeof original[key] === 'function');
    expect(functions.filter((key) => !NOT_COMPARED[name]?.includes(key)).sort()).toEqual(
      Object.keys(cases[name]).sort(),
    );
  });

  it.each(Object.keys(cases[name]))('%s answers as the original', async (key) => {
    expect(ported[key]).not.toBe(original[key]);
    for (const parameters of cases[name][key]()) {
      const expected = comparable(await settle(() => original[key](...parameters)));
      const actual = comparable(await settle(() => ported[key](...parameters)));
      expect({ parameters, value: actual }).toStrictEqual({ parameters, value: expected });
    }
  });
});

describe('subRemap.remapSubs', () => {
  it('makes the calls of the original', async () => {
    const original = await import('@oracle/utils/subRemap.ts');
    const ported = await import('src/utils/subRemap.js');
    for (let round = 0; round < ROUNDS; round += 1) {
      const mappings = list(3, mapping);
      const subs = list(4, () => pick(SUBS));
      const options = { apply: chance(0.8), allowUnmapped: chance(0.5) };
      const observe = async ({ remapSubs }) => {
        const log = [];
        return { value: await settle(() => remapSubs(subStore(subs, log), mappings, options)), log };
      };
      expect(await observe(ported)).toStrictEqual(await observe(original));
    }
  });
});

describe('clerkImport.runClerkImport', () => {
  it('makes the calls of the original', async () => {
    const original = await import('@oracle/utils/clerkImport.ts');
    const ported = await import('src/utils/clerkImport.js');
    for (let round = 0; round < ROUNDS; round += 1) {
      const clerkUsers = list(3, (index) => ({ id: `user_${index}`, externalId: String(index) }));
      const users = list(5, zitadelUser);
      const plan = original.planClerkImport(users, clerkUsers, { previousPasswordHashes: new Map() });
      const failing = pick(['0', '1', 'user_0', 'user_1', undefined]);
      const observe = async ({ runClerkImport }) => {
        const log = [];
        const store = {
          createUser: async (input) => {
            log.push(['create', input]);
            if (input.external_id === failing) {
              throw new TypeError('refused');
            }
            return { id: `new_${input.external_id}`, object: 'user' };
          },
          updatePassword: async (...parameters) => {
            log.push(['update', ...parameters]);
            if (parameters[0] === failing) {
              throw new Error('');
            }
          },
        };
        return { value: await settle(() => runClerkImport(store, plan)), log };
      };
      expect(await observe(ported)).toStrictEqual(await observe(original));
    }
  });
});

describe('invites', () => {
  it('draw codes and tokens of the same shape, never twice', async () => {
    const { generateInviteCode } = await import('src/utils/invite-code.js');
    const { generateInviteToken } = await import('src/utils/invite-token.js');
    const codes = new Set(Array.from({ length: 2000 }, () => generateInviteCode()));
    const tokens = new Set(Array.from({ length: 2000 }, () => generateInviteToken()));
    expect([codes.size, tokens.size]).toEqual([2000, 2000]);
    expect([...codes].every((code) => /^[0-9A-HJKMNP-TV-Z]{10}$/.test(code))).toBe(true);
    expect(new Set([...codes].join('')).size).toBe(32);
    expect([...tokens].every((token) => /^[\w-]{24}$/.test(token))).toBe(true);
  });
});

describe('exceptions', () => {
  it.each([
    ['featureNotEnabled', 'FeatureNotEnabledException', ['connection-restic']],
    ['unsupportedConnectionType', 'UnsupportedConnectionTypeException', ['ftp']],
    ['connectionOwnsRepositories', 'ConnectionOwnsRepositoriesException', []],
    ['connectionHasWriteOnceRepositories', 'ConnectionHasWriteOnceRepositoriesException', []],
    ['ticketRequired', 'TicketRequiredException', [Object.values(TicketAction)[0]]],
    ['repositoryNotFound', 'RepositoryNotFoundException', ['id']],
  ])('%s is a %s', (name, className, parameters) => {
    const error = moduleFunction('exceptions.classes', name)(...parameters);
    expect(error).toBeInstanceOf(originalExceptions[className]);
    expect(describeError(error)).toStrictEqual(describeError(new originalExceptions[className](...parameters)));
  });
});

describe('values', () => {
  const plain = (value) => {
    if (value instanceof Set) {
      return [...value];
    }
    return typeof value?.toMillis === 'function' ? value.toMillis() : value;
  };
  const { LETTERS: _, ...exported } = constants;
  const expected = {
    ...exported,
    CHECKOUT_COUNTRIES: country.CHECKOUT_COUNTRIES,
    CREDIT_MINIMUM: storageCredit.CREDIT_MINIMUM,
    DEFAULT_CONFIG: settings.DEFAULT_CONFIG,
    RUNNING_BACKUP_PATIENCE_MS: schedules.RUNNING_BACKUP_PATIENCE_MS,
    SUCCESSFUL_BACKUP_STATUSES: schedules.SUCCESSFUL_BACKUP_STATUSES,
  };

  it('are those of the original', () => {
    expect(moduleFunction('values', 'exportedValues')()).toStrictEqual(
      Object.fromEntries(Object.entries(expected).map(([name, value]) => [name, plain(value)])),
    );
  });
});

describe('enums', () => {
  it('have the values of the original', () => {
    const originals = { ...enums, ...schemaEnums };
    const valuesOf = (members) => {
      const values = Object.values(members);
      return values.some((value) => typeof value === 'number')
        ? values.filter((value) => typeof value === 'number')
        : values;
    };
    expect(moduleFunction('values', 'exportedEnums')()).toStrictEqual(
      Object.fromEntries(Object.entries(originals).map(([name, members]) => [name, valuesOf(members)])),
    );
  });
});

describe('table rows', () => {
  const readRow = moduleFunction('values', 'readRow');
  const { enums: databaseEnums, tables } = schemaFromCode();
  const valuesOf = Object.fromEntries(databaseEnums.map(({ name, values }) => [name, values]));
  const JSON_VALUES = {
    'emailCampaigns.audience': {
      ...{ allUsers: true, includeDisabled: false, userIds: ['b', 'a'], emails: [], featureFlags: [] },
      ...{ connectionTypes: ['immich'], allowlistPending: true },
    },
    'repositorySchedules.schedules': [{ cron: '0 3 * * *', timezone: 'UTC' }],
  };
  const { BackupNotificationFrequency, BillingEvidenceSource, BillingNoticeKind } = schemaEnums;
  const { BillingProviderName, BillingRoute } = schemaEnums;
  const TEXT_VALUES = {
    'billingNotices.kind': BillingNoticeKind.PaymentFailed,
    'billingTaxEvidence.source': BillingEvidenceSource.Customer,
    'emailCampaigns.category': 'marketing',
    'emailCampaigns.stage': 'draft',
    'emailCampaignRecipients.status': 'pending',
    'emailSuppressions.reason': 'bounced',
    'storageCredits.source': 'offer',
    frequency: BackupNotificationFrequency.StatusChange,
    provider: BillingProviderName.Stripe,
    route: BillingRoute.SelfManaged,
    inactiveReason: BillingInactiveReason.Cancelled,
    fromStatus: BillingStatus.New,
    toStatus: BillingStatus.Active,
    'billingSubscriptions.status': BillingStatus.Active,
  };
  const SAMPLES = {
    'timestamp with time zone': new Date(NOW),
    boolean: true,
    integer: 7,
    jsonb: { z: 1, a: [null, 'x'], 2: true },
  };

  const sample = (table, column) => {
    const key = `${table.name}.${column.name}`;
    const known = JSON_VALUES[key] ?? TEXT_VALUES[key] ?? TEXT_VALUES[column.name];
    const value = known ?? valuesOf[column.enumName]?.[0] ?? SAMPLES[column.type] ?? `${column.type} of ${column.name}`;
    return column.isArray ? [value, value] : value;
  };

  it('exist for every table', () => expect(tables).toHaveLength(54));

  it.each(tables.map((table) => [table.name, table]))('%s keep every column', (name, table) => {
    const full = Object.fromEntries(table.columns.map((column) => [column.name, sample(table, column)]));
    const empty = table.columns.filter(({ nullable }) => nullable).map((column) => [column.name, null]);
    const sparse = { ...full, ...Object.fromEntries(empty) };
    expect(readRow(name, full)).toStrictEqual(full);
    expect(readRow(name, sparse)).toStrictEqual(sparse);
  });
});

describe('schemas', () => {
  const inputs = {
    configOverrides: [
      ...[{}, { restic_pack_size_mib: 1 }, { restic_pack_size_mib: 128 }, { restic_pack_size_mib: 129 }],
      ...[
        { restic_pack_size_mib: 0 },
        { restic_pack_size_mib: 1.5 },
        { restic_pack_size_mib: '16' },
        { other: 1, more: 2 },
      ],
      ...[
        { connections_math: 'cores*2' },
        { connections_math: 'eval()' },
        { connections_math: 5, other: 1 },
        null,
        'text',
      ],
      ...[{ restic_pack_size_mib: undefined, connections_math: undefined }, { restic_pack_size_mib: null }],
    ],
    cursorPagination: [
      ...[{}, { cursor: '019535d9-3df7-79fb-b466-fa907fa17f9e' }, { cursor: 'x' }, { cursor: '' }, { limit: '10' }],
      ...[{ limit: '-1' }, { limit: '' }, { limit: 10 }, { limit: '1\n' }, { limit: '٣' }, { limit: '5', other: 1 }],
    ],
    'api.cursorPagination': [
      ...['2026-01-01T00:00:00Z', '2026-01-01T00:00:00.123+02:00', '2026-01-01', 'x', '', '2026-02-30T00:00:00Z'],
      ...['2026-01-01T00:00Z', '2026-01-01T00:00:00', '2026-01-01T00:00:00+0200', 5],
    ].map((cursor) => ({ cursor, limit: '5' })),
    sortOrder: ['asc', 'desc', 'ASC', '', null, undefined, 1],
  };
  const originals = {
    configOverrides: settings.configOverridesSchema,
    cursorPagination: pagination.CursorPaginationSchema,
    'api.cursorPagination': apiPagination.CursorPaginationDto.schema,
    sortOrder: pagination.SortOrderSchema,
  };
  const parseWith = safeParse('values', 'parseWith');

  it.each(Object.keys(inputs))('%s reads as zod does', (name) => {
    const parse = (input) => {
      const { success, data, error } = originals[name].safeParse(input);
      return { success, data, issues: error && JSON.parse(JSON.stringify(error.issues)) };
    };
    for (const input of inputs[name]) {
      const { success, data, error } = parseWith(name, input);
      expect({ input, success, data, issues: error?.issues }).toStrictEqual({ input, ...parse(input) });
    }
  });
});
