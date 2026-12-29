import { BillingRepository as OriginalBilling } from '@oracle/repositories/billing.repository.ts';
import { BillingAccountRepository as OriginalAccounts } from '@oracle/repositories/billingAccount.repository.ts';
import { BillingCustomerRepository as OriginalCustomers } from '@oracle/repositories/billingCustomer.repository.ts';
import * as originalEntitlements from '@oracle/repositories/billingEntitlement.repository.ts';
import { BillingSubscriptionRepository as OriginalSubscriptions } from '@oracle/repositories/billingSubscription.repository.ts';
import * as originalOffers from '@oracle/repositories/storageOffer.repository.ts';
import * as originalTransaction from '@oracle/repositories/transaction.ts';
import { BillingRepository } from 'src/repositories/billing.repository.js';
import { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import { BillingCustomerRepository } from 'src/repositories/billingCustomer.repository.js';
import * as entitlements from 'src/repositories/billingEntitlement.repository.js';
import { BillingSubscriptionRepository } from 'src/repositories/billingSubscription.repository.js';
import * as offers from 'src/repositories/storageOffer.repository.js';
import * as transaction from 'src/repositories/transaction.js';
import { START, compareRepositories, fakeClock, observe } from '../../js/differential.mjs';
import { randomSource } from '../../js/random.mjs';

const at = new Date(1000);
const later = new Date(Date.UTC(2027, 0, 1));
const failure = (code) => Object.assign(new Error(`failed with ${code}`), { code });

const membership = { billingAccountId: 'a1', ownerId: 'u1' };

const invite = {
  id: 'i1',
  billingAccountId: 'a1',
  email: 'ada@futo.org',
  tokenHash: 'hash',
  createdAt: at,
  expiresAt: later,
  emailSentAt: null,
  acceptedAt: null,
  acceptedByUserId: null,
  revokedAt: null,
};

const failingFirst = (failures, answer) => {
  let remaining = failures;
  return (sql) => {
    if (sql.startsWith('SELECT pg_advisory') && remaining-- > 0) {
      throw failure('40P01');
    }
    return answer(sql);
  };
};

const createdMembership = () => {
  let looked = 0;
  return (sql) => {
    if (sql.startsWith('select "billingAccountMembers"')) {
      return looked++ === 0 ? [] : [membership];
    }
    return sql.startsWith('select "id"') ? [{ id: 'a1' }] : [];
  };
};

compareRepositories({
  Original: OriginalAccounts,
  Ported: BillingAccountRepository,
  rows: [{ id: 'a1' }],
  rowsOf: {
    withTransaction: [membership],
    getMembership: [membership, { ...membership, ownerId: 'u2' }],
    getOrCreateMembership: [membership],
    getMembers: [
      { id: 'u1', name: 'Ada', email: 'ada@futo.org', joinedAt: at, billableBytes: '9007199254740993' },
      { id: 'u2', name: '', email: 'bob@futo.org', joinedAt: later, billableBytes: '0' },
    ],
    countBackups: [{ count: '12' }],
    sumBillableBytes: [
      { id: 'u1', bytes: '9007199254740993' },
      { id: 'u1', bytes: null },
    ],
    sumBillableBytesForUsers: [{ bytes: '77' }],
    sumBillableBytesByOwner: [
      { id: 'u2', bytes: '5' },
      { id: 'u1', bytes: null },
    ],
    sumStoredBytesByOwner: [{ id: 'u1', bytes: '5' }],
    sumStoredBytes: [{ id: 'u1', bytes: '5' }],
    getFamilyMemberIds: [{ userId: 'u2' }, { userId: 'u3' }, { userId: 'u2' }],
    countMembers: [{ count: '3' }],
    getOwnersLeftSince: [{ ownerId: 'u4' }, { ownerId: 'u4' }],
    getLastLeftFamilyAt: [{ leftAt: at }],
    createInvite: [invite],
    getPendingInvites: [invite, { ...invite, id: 'i2', emailSentAt: at }],
    getPendingInviteByTokenHash: [
      { id: 'i1', billingAccountId: 'a1', email: 'ada@futo.org', expiresAt: later, ownerName: 'Ada' },
    ],
    getLatestWaitingDeparture: [{ leftAt: at }],
  },
  cases: {
    withTransaction: [
      [(accounts) => accounts.getMembership('u1')],
      [(accounts) => accounts.withTransaction((nested) => nested.getMembership('u2', { forUpdate: true }))],
      [
        async (accounts) => {
          await accounts.lockUser('u1');
          throw failure('40P01');
        },
      ],
      [
        async (accounts) => {
          await accounts.lockUser('u1');
          throw failure('23505');
        },
      ],
    ],
    getMembership: [['u1'], ['u1', {}], ['u1', { forUpdate: true }], ['u1', { forUpdate: false }]],
    lockUser: [['u1']],
    getOrCreateMembership: [['u1'], ['u1', { forUpdate: true }]],
    lockAccounts: [[['b', 'a', 'b', 'B', '\u{1F600}', '\u{FFFF}']], [[]]],
    getMembers: [['a1']],
    countBackups: [['u1']],
    sumBillableBytes: [['u1'], ['u9']],
    sumBillableBytesForUsers: [[['u1', 'u2']], [[]]],
    sumBillableBytesByOwner: [[['u1', 'u2', 'u1']]],
    sumStoredBytesByOwner: [[['u1']]],
    sumStoredBytes: [['u1'], ['u9']],
    getFamilyMemberIds: [[]],
    countMembers: [['a1']],
    moveMember: [['u1', 'a1']],
    getOwnersLeftSince: [['u1', at]],
    getLastLeftFamilyAt: [['u1']],
    getOrCreateOwnedAccount: [['u1']],
    deleteAccount: [['a1']],
    createInvite: [[{ billingAccountId: 'a1', email: 'ada@futo.org', tokenHash: 'hash', expiresAt: later }]],
    getPendingInvites: [['a1']],
    getPendingInviteByTokenHash: [['hash'], ['hash', { forUpdate: true }]],
    revokePendingInvites: [
      ['a1', {}],
      ['a1', { id: 'i1' }],
      ['a1', { email: 'ÀDA@Futo.ORG' }],
      ['a1', { id: 'i1', email: '' }],
      ['a1', { id: undefined, email: undefined }],
    ],
    markInviteAccepted: [['i1', 'u1']],
    markInviteEmailSent: [['i1']],
    getLatestWaitingDeparture: [['u1', at]],
    liftRejoinWait: [
      ['u1', at, { action: 'family.lift-wait', userId: 'u1', detail: { staffSub: 'staff', reason: 'why' } }],
    ],
  },
});

const customer = {
  id: 'c1',
  userId: 'u1',
  provider: 'stripe',
  providerCustomerId: 'cus_1',
  createdAt: at,
  confirmedIp: null,
  confirmedIpAt: null,
};

compareRepositories({
  Original: OriginalCustomers,
  Ported: BillingCustomerRepository,
  rows: [customer, { ...customer, id: 'c2', userId: null, confirmedIp: '::1', confirmedIpAt: at }],
  rowsOf: {
    getOpenCheckouts: [
      {
        id: 'k1',
        billingCustomerId: 'c1',
        provider: 'stripe',
        providerCheckoutId: 'cs_1',
        route: 'provider_merchant',
        expiresAt: later,
        createdAt: at,
      },
    ],
  },
  cases: {
    createCustomer: [[{ userId: 'u1', provider: 'stripe', providerCustomerId: 'cus_1' }]],
    createCheckout: [
      [
        {
          billingCustomerId: 'c1',
          provider: 'stripe',
          providerCheckoutId: 'cs_1',
          route: 'self_managed',
          expiresAt: later,
        },
      ],
    ],
    createTaxEvidence: [
      [
        [
          {
            billingCustomerId: 'c1',
            source: 'customer',
            billingCountry: 'US',
            billingPostcode: null,
            ipAddress: '::1',
          },
        ],
      ],
      [
        [
          { billingCustomerId: 'c1', source: 'customer', billingCountry: 'US', billingPostcode: '1', ipAddress: null },
          { billingCustomerId: 'c1', source: 'provider', billingCountry: 'DE' },
        ],
      ],
      [[{ billingCustomerId: 'c1', source: 'provider', billingCountry: 'DE' }]],
      [[]],
    ],
    getCustomer: [['c1']],
    getCustomerByUser: [['u1']],
    getOpenCheckouts: [['c1']],
    getCustomerByProviderId: [['fake', 'cus_1']],
    clearStaleConfirmedIps: [[]],
    markCheckoutClosed: [['k1']],
    updateConfirmedIp: [
      ['u1', '203.0.113.7'],
      ['u1', null],
    ],
  },
});

const entitlement = {
  id: 'e1',
  userId: 'u1',
  domain: null,
  endsAt: later,
  revokedAt: null,
  revokedBy: null,
  reason: 'test',
  createdBy: 'staff',
  createdAt: at,
  freeGigabytes: 10,
  requiresSubscription: true,
  keepMinimum: false,
};

const grant = {
  userId: 'u1',
  freeGigabytes: null,
  requiresSubscription: false,
  keepMinimum: false,
  endsAt: null,
  revokedAt: at,
  createdAt: at,
};

const withEmail = [
  { ...entitlement, email: 'ada@futo.org' },
  { ...entitlement, id: 'e2', userId: null, domain: 'futo.org', freeGigabytes: null, email: null },
];

compareRepositories({
  Original: originalEntitlements.BillingEntitlementRepository,
  Ported: entitlements.BillingEntitlementRepository,
  rows: [entitlement],
  rowsOf: {
    get: withEmail,
    list: withEmail,
    getForUser: withEmail,
    getGrants: [grant, { ...grant, userId: 'u3' }, { ...grant, freeGigabytes: 5 }, { ...grant, userId: 'u2' }],
  },
  cases: {
    create: [
      [
        {
          userId: 'u1',
          freeGigabytes: undefined,
          requiresSubscription: undefined,
          keepMinimum: true,
          endsAt: null,
          reason: 'test',
          createdBy: 'staff',
          createdAt: at,
        },
      ],
      [{ userId: 'u1', freeGigabytes: 5, endsAt: later, reason: 'test', createdBy: 'staff', createdAt: at }],
      [{ domain: 'futo.org', requiresSubscription: false, endsAt: null, reason: '', createdBy: '', createdAt: at }],
    ],
    revoke: [['e1', 'staff']],
    get: [['e1']],
    list: [[]],
    getForUser: [['u1']],
    getGrants: [[['u1', 'u2', 'u1']], [['u9']]],
  },
});

const subscription = {
  id: 's1',
  billingCustomerId: 'c1',
  provider: 'stripe',
  providerSubscriptionId: 'sub_1',
  providerPriceId: 'price_1',
  route: 'provider_merchant',
  status: 'active',
  currency: 'usd',
  startedAt: at,
  currentPeriodStart: at,
  currentPeriodEnd: later,
  cancelAt: null,
  endedAt: null,
  inactiveReason: null,
  billingCountry: 'US',
  paymentFailedAt: null,
  syncedAt: at,
  createdAt: at,
};

const { id: _id, billingCustomerId: _customer, createdAt: _created, ...state } = subscription;
const orderedState = {
  providerSubscriptionId: state.providerSubscriptionId,
  providerPriceId: state.providerPriceId,
  route: state.route,
  status: state.status,
  inactiveReason: 'payment_failed',
  currency: state.currency,
  startedAt: at,
  currentPeriodStart: at,
  currentPeriodEnd: later,
  cancelAt: later,
  endedAt: null,
  billingCountry: null,
  provider: 'stripe',
  paymentFailedAt: at,
  syncedAt: at,
};

const statement = {
  id: 't1',
  billingSubscriptionId: 's1',
  provider: 'stripe',
  providerInvoiceId: 'in_1',
  status: 'paid',
  periodStart: at,
  periodEnd: later,
  megabyteMonths: '9007199254740993',
  subtotal: '100',
  tax: '0',
  total: '-5',
  currency: 'usd',
  documentUrl: null,
  syncedAt: at,
  createdAt: at,
  paidAt: at,
  paidAtCheckedAt: null,
};

const event = { provider: 'stripe', providerEventId: 'evt_1', type: 'invoice.paid', occurredAt: at };
const storedEvent = {
  provider: 'stripe',
  providerEventId: 'evt_1',
  billingSubscriptionId: null,
  type: 'invoice.paid',
  occurredAt: at,
  receivedAt: at,
};

compareRepositories({
  Original: OriginalSubscriptions,
  Ported: BillingSubscriptionRepository,
  rows: [subscription, { ...subscription, id: 's2', endedAt: later, inactiveReason: 'cancelled', status: 'inactive' }],
  rowsOf: {
    getProviderEvent: [storedEvent],
    getSubscriptionsToReconcile: [
      { ...subscription, userId: 'u1', providerCustomerId: 'cus_1' },
      { ...subscription, userId: null, providerCustomerId: 'cus_2' },
    ],
    countOpenByStatus: [
      { status: 'active', count: '4' },
      { status: 'new', count: '0' },
    ],
    getActiveSubscriberUsage: [
      { userId: 'u1', providerPriceId: 'price_1', billableBytes: '12', storedBytes: '9007199254740993' },
      { userId: 'u2', providerPriceId: 'price_1', billableBytes: null, storedBytes: null },
    ],
    getStatements: [
      { ...statement, currentPeriodStart: at, cancelAt: null, endedAt: later },
      { ...statement, id: 't2', documentUrl: 'https://x', currentPeriodStart: at, cancelAt: at, endedAt: null },
    ],
    getStatementPeriodsBefore: [{ periodStart: at, periodEnd: later, status: 'draft', total: '12' }],
    getPaidStatementsMissingPaidAt: [{ providerInvoiceId: 'in_1' }, { providerInvoiceId: 'in_2' }],
    getCustomerStatement: [{ status: 'open', provider: 'fake' }],
    getStatementPeriod: [{ periodStart: at, periodEnd: later }],
    inactivatePaymentFailed: [{ id: 's1' }, { id: 's2' }],
  },
  cases: {
    withTransaction: [
      [(subscriptions) => subscriptions.getLatestSubscription('c1')],
      [
        async (subscriptions) => {
          await subscriptions.getLatestSubscription('c1');
          throw failure('40P01');
        },
      ],
      [(subscriptions) => subscriptions.inactivatePaymentFailed(at, 'nested')],
    ],
    createProviderEvent: [[{ ...event, billingSubscriptionId: null }], [{ ...event, billingSubscriptionId: 's1' }]],
    createSubscription: [
      [{ ...orderedState, billingCustomerId: 'c1' }],
      [
        {
          ...orderedState,
          billingCountry: undefined,
          cancelAt: undefined,
          inactiveReason: undefined,
          billingCustomerId: 'c1',
        },
      ],
    ],
    createStatusChange: [
      [{ billingSubscriptionId: 's1', fromStatus: null, toStatus: 'new', reason: 'why' }],
      [{ billingSubscriptionId: 's1', fromStatus: 'new', toStatus: 'active', reason: '' }],
    ],
    getSubscriptionForUpdate: [['stripe', 'sub_1']],
    getProviderEvent: [['stripe', 'evt_1']],
    getLatestSubscription: [['c1']],
    getLatestSubscriptionByUser: [['u1']],
    getSubscriptionsToReconcile: [[at]],
    countOpenByStatus: [[]],
    getActiveSubscriberUsage: [[]],
    getStatements: [['c1']],
    getStatementPeriodsBefore: [['s1', later]],
    getPaidStatementsMissingPaidAt: [['stripe', 200]],
    setStatementPaidAt: [['stripe', 'in_1', at]],
    markPaidAtChecked: [['stripe', 'in_1']],
    getCustomerStatement: [['c1', 'in_1']],
    recordStaffAction: [['u1', { staffSub: 'staff', reason: 'why', billingAction: 'cancel-now', invoiceId: 'in_1' }]],
    getStatementPeriod: [['s1', at]],
    updateSubscription: [
      ['s1', orderedState],
      ['s1', { ...orderedState, billingCountry: undefined }],
    ],
    saveStatement: [
      [
        {
          billingSubscriptionId: 's1',
          provider: 'stripe',
          providerInvoiceId: 'in_1',
          status: 'open',
          periodStart: at,
          periodEnd: later,
          megabyteMonths: 5,
          subtotal: 1,
          tax: 0,
          total: -1,
          currency: 'usd',
          documentUrl: null,
          paidAt: null,
          syncedAt: later,
        },
      ],
    ],
    inactivatePaymentFailed: [[at, 'grace period over']],
  },
});

const usageRow = {
  day: at,
  megabyteMonths: '9007199254740993',
  reportedAt: null,
  reportAttempts: 2,
  lastReportError: 'no',
};
const billingAnswers =
  (withSubscription = true) =>
  (sql) => {
    if (sql.includes('from "billingCustomers"')) {
      return [{ id: 'c1', provider: 'stripe', providerCustomerId: 'cus_1' }];
    }
    if (sql.includes('from "billingSubscriptions"')) {
      const { id, status, route, currentPeriodEnd, cancelAt, endedAt } = subscription;
      return withSubscription ? [{ id, status, route, currentPeriodEnd, cancelAt, endedAt }] : [];
    }
    if (sql.includes('from "billingUsageRecords"')) {
      return [usageRow];
    }
    if (sql.includes('from "billingStatements"')) {
      return [{ providerInvoiceId: 'in_1', status: 'paid', total: '12', currency: 'usd', periodEnd: later }];
    }
    if (sql.includes('from "billingStatusChanges"')) {
      return [{ id: 'h1', toStatus: 'active', reason: 'why', changedAt: at }];
    }
    return [{ providerEventId: 'evt_1', type: 'invoice.paid', occurredAt: at }];
  };

compareRepositories({
  Original: OriginalBilling,
  Ported: BillingRepository,
  rowsOf: { getByUser: billingAnswers() },
  cases: { getByUser: [['u1']] },
});

const offer = {
  id: 'o1',
  name: 'Supporters',
  roleIds: ['r1', 'quote " and \\'],
  discordUserIds: ['d1'],
  freeGigabytes: 100,
  requiresSubscription: false,
  keepMinimum: false,
  endsAt: null,
  emailTemplate: 'thank_you',
  createdBy: 'staff',
  createdAt: at,
  closedAt: null,
  closedBy: null,
  editHistory: null,
  isCredit: false,
  creditExpiresAt: null,
};

const creditOffer = { ...offer, isCredit: true, creditExpiresAt: later };

const terms = {
  name: 'Supporters',
  freeGigabytes: 200,
  requiresSubscription: false,
  keepMinimum: false,
  endsAt: null,
  roleIds: ['r1', 'r2', 'r1'],
  discordUserIds: ['d1', 'd1'],
  emailTemplate: null,
};

// A DTO has its keys in this order.
const creditTerms = { isCredit: true, creditExpiresAt: later, ...terms };

const member = { discordUserId: 'd1', roleIds: ['r9', 'r1'] };
const user = { id: 'u1', email: 'ada@futo.org', disabled: false };

const credit = {
  id: 'k9',
  userId: 'u1',
  source: 'offer',
  reference: 'o1/u1',
  megabyteMonths: '100000',
  reason: 'Discord offer: Supporters',
  createdBy: 'staff',
  createdAt: at,
  endsAt: later,
  revokedAt: null,
  revokedBy: null,
};

const offerAnswers =
  ({ current = [offer], count = 1, grants = [], link = [user], claimed = [], replaced = grants, isIssued } = {}) =>
  (sql) => {
    if (sql.includes('count(*) as "count"')) {
      return [{ count: String(count) }];
    }
    if (sql.includes('"billingEntitlements" as "grant" on "grant"."id" = "claim"')) {
      return grants;
    }
    if (sql.includes('WITH ended')) {
      return replaced.map(({ id }) => ({ id }));
    }
    if (sql.startsWith('select * from "storageOffers"')) {
      return current;
    }
    if (sql.includes('from "discordLinks"')) {
      return link;
    }
    if (sql.includes('from "storageOfferClaims"') && sql.includes('"creditRevokedAt"')) {
      return claimed;
    }
    if (sql.startsWith('insert into "billingEntitlements"')) {
      return [{ id: 'e9' }];
    }
    if (sql.startsWith('insert into "storageCredits"')) {
      return isIssued ? [] : [credit];
    }
    if (sql.startsWith('select * from "storageCredits"')) {
      return [credit];
    }
    return sql.startsWith('update "storageOffers"') || sql.startsWith('insert into "storageOffers"') ? current : [];
  };

const emailedCredit = (megabyteMonths) => [
  {
    userId: 'u1',
    email: 'ada@futo.org',
    disabled: false,
    id: 'k1',
    megabyteMonths,
    endsAt: later,
    emailTemplate: 'thank_you',
  },
];

const emailedEntitlement = (sql) =>
  sql.includes('"storageCredits"')
    ? []
    : [
        {
          userId: 'u1',
          email: 'ada@futo.org',
          disabled: false,
          emailTemplate: null,
          id: 'e1',
          freeGigabytes: 5,
          requiresSubscription: true,
          keepMinimum: false,
          endsAt: null,
        },
      ];

const change = { ...terms, expectedRevision: 1, expectedClaimCount: 1, upgradeCount: 0 };

compareRepositories({
  Original: originalOffers.StorageOfferRepository,
  Ported: offers.StorageOfferRepository,
  rows: [offer],
  rowsOf: {
    update: offerAnswers(),
    list: [{ ...offer, claimCount: '3' }],
    close: [{ id: 'o1' }],
    claims: [
      {
        entitlementId: null,
        creditId: null,
        userId: null,
        email: null,
        discordUserId: 'd1',
        claimedAt: at,
        revokedAt: null,
        freeGigabytes: null,
        requiresSubscription: null,
        keepMinimum: null,
        endsAt: null,
      },
      {
        entitlementId: null,
        creditId: 'k1',
        userId: 'u1',
        email: 'ada@futo.org',
        discordUserId: 'd2',
        claimedAt: at,
        revokedAt: at,
        freeGigabytes: 500,
        requiresSubscription: null,
        keepMinimum: null,
        endsAt: later,
      },
    ],
    dueEmails: [{ id: 'k1', emailAttempts: 2 }],
    emailRecipient: emailedCredit('500000'),
    preview: offerAnswers(),
    claim: offerAnswers(),
  },
  answers: {
    create: [[creditOffer]],
    get: [[creditOffer]],
    list: [[{ ...creditOffer, claimCount: '0' }]],
    update: [offerAnswers({ current: [creditOffer] })],
    emailRecipient: [emailedCredit('1'), emailedEntitlement],
    preview: [offerAnswers({ current: [creditOffer] })],
    claim: [offerAnswers({ current: [creditOffer] }), offerAnswers({ current: [creditOffer], isIssued: true })],
  },
  cases: {
    create: [
      ['staff', terms],
      ['staff', creditTerms],
      ['staff', { isCredit: true, ...terms }],
      ['staff', { creditExpiresAt: null, ...terms }],
    ],
    update: [
      ['o1', 'staff', change],
      ['o1', 'staff', { ...creditTerms, ...change }],
      ['o1', 'staff', { isCredit: true, ...change }],
    ],
    list: [[]],
    get: [['o1']],
    close: [['staff', 'o1']],
    claims: [['o1']],
    dueEmails: [[later]],
    emailRecipient: [['k1', at]],
    recordEmailAttempt: [
      ['k1', later],
      ['k1', null],
    ],
    preview: [
      ['o1', member],
      ['o1', member, undefined, 'u1'],
      ['o1', member, undefined, 'u2'],
    ],
    claim: [
      ['o1', member, 'u1'],
      ['o1', member, 'u1', undefined],
      ['o1', member, 'u1', 1],
      ['o1', member, 'u1', 2],
      ['o1', member, 'u2'],
    ],
  },
});

const describeClaim = ({ status = 'saved', creditId, entitlementId }) => {
  if (status !== 'claimed') {
    return status;
  }
  return creditId ? 'claimed a credit' : `claimed ${entitlementId && 'an entitlement'}`;
};

const thrownBy = (work) => {
  try {
    return work();
  } catch (error) {
    return error.message;
  }
};

const compareWith = async (Original, Ported, method, parameters, answer) => {
  const expected = await observe(Original, method, parameters, answer());
  expect(await observe(Ported, method, parameters, answer())).toStrictEqual(expected);
  return expected;
};

describe('billing repositories in cases one answer cannot reach', () => {
  fakeClock();

  it('creates a membership, and retries it after a deadlock', async () => {
    for (const failures of [0, 1, 2, 3]) {
      const expected = await compareWith(
        OriginalAccounts,
        BillingAccountRepository,
        'getOrCreateMembership',
        ['u1', { forUpdate: true }],
        () => failingFirst(failures, createdMembership()),
      );
      expect(expected.value ?? expected.error[3]).toEqual(failures === 3 ? '40P01' : membership);
    }
  });

  it('sends nothing for an empty list', async () => {
    for (const [Original, Ported, method] of [
      [OriginalAccounts, BillingAccountRepository, 'sumBillableBytesByOwner'],
      [OriginalAccounts, BillingAccountRepository, 'sumStoredBytesByOwner'],
      [originalEntitlements.BillingEntitlementRepository, entitlements.BillingEntitlementRepository, 'getGrants'],
    ]) {
      const expected = await compareWith(Original, Ported, method, [[]], () => []);
      expect(expected).toEqual({ statements: [], value: new Map(), inOrder: 'Map(0) {}' });
    }
  });

  it('describes a customer without a subscription', async () => {
    await compareWith(OriginalBilling, BillingRepository, 'getByUser', ['u1'], () => billingAnswers(false));
  });

  it('upgrades the grants that have not ended at that moment', async () => {
    const ends = [2999, 3000, 3001].map((elapsed) => new Date(START + elapsed));
    const grants = ends.map((endsAt, index) => ({ ...terms, id: `g${index}`, freeGigabytes: 100, endsAt }));
    const parameters = ['o1', 'staff', { ...terms, expectedRevision: 1, expectedClaimCount: 1, upgradeCount: 1 }];
    const { value, statements } = await compareWith(
      originalOffers.StorageOfferRepository,
      offers.StorageOfferRepository,
      'update',
      parameters,
      () => offerAnswers({ grants, replaced: [{ id: 'k3' }] }),
    );
    expect(value).toBeDefined();
    expect(statements.find(([sql]) => sql.includes('WITH ended'))[1][2]).toEqual(['g2']);
  });

  it('takes the first problem an offer meets', async () => {
    const outcomes = new Set();
    const ticks = [1, 2, 3].map((seconds) => new Date(START + seconds * 1000));
    for (let seed = 0; seed < 3000; seed++) {
      const { pick, list, next } = randomSource(seed);
      const often = (value, others) => (next() < 0.8 ? value : pick(others));
      const dates = [null, at, ...ticks, later];
      const isCredit = next() < 0.3;
      const changes = {
        ...pick([{}, {}, { isCredit }, { isCredit: true, creditExpiresAt: pick(dates) }, { creditExpiresAt: null }]),
        ...terms,
        name: pick(['Supporters', 'O\u2028ther']),
        freeGigabytes: pick([100, 200, 50]),
        requiresSubscription: often(false, [true]),
        endsAt: often(null, dates),
        roleIds: pick([offer.roleIds, terms.roleIds, []]),
        discordUserIds: pick([['d1', 'd1'], ['d2']]),
        emailTemplate: pick(['thank_you', 'generic', null]),
      };
      const edits = list(2, (index) => ({ upgraded: index, b: 1, a: [null, 'x'] }));
      const current = {
        ...offer,
        endsAt: often(null, dates),
        closedAt: often(null, [at]),
        emailTemplate: pick(['thank_you', null, '']),
        editHistory: pick([null, { entries: edits }, { entries: edits, extra: 1 }]),
        isCredit,
        creditExpiresAt: isCredit ? often(null, dates) : null,
      };
      const grants = list(3, (index) => ({
        id: `g${index}`,
        freeGigabytes: pick([100, 200, null, 50]),
        endsAt: often(null, dates),
        requiresSubscription: often(false, [true]),
        keepMinimum: often(false, [true]),
      }));
      const answer = () =>
        offerAnswers({
          current: often([current], [[]]),
          count: often(1, [0, 2]),
          grants,
          link: often([user], [[], [{ ...user, disabled: true }], [{ ...user, id: 'u2' }]]),
          claimed: often(
            [],
            [
              [{ discordUserId: 'd1', userId: 'u1', revokedAt: null, creditRevokedAt: null }],
              [{ discordUserId: 'd1', userId: 'u1', revokedAt: at, creditRevokedAt: null }],
              [{ discordUserId: 'd1', userId: 'u1', revokedAt: null, creditRevokedAt: at }],
              [{ discordUserId: 'd1', userId: null, revokedAt: null, creditRevokedAt: null }],
              [{ discordUserId: 'd2', userId: 'u1', revokedAt: null, creditRevokedAt: null }],
            ],
          ),
          replaced: often(grants, [grants.slice(1)]),
          isIssued: next() < 0.2,
        });
      const scripted = answer();
      const revision = edits.length + 1;
      const stated = {
        expectedRevision: often(current.editHistory ? revision : 1, [1, 2, 3]),
        expectedClaimCount: often(1, [0]),
        upgradeCount: pick([0, 0, 1, 2, 3]),
      };
      const visitor = often(member, [{ discordUserId: 'd7', roleIds: ['r9'] }]);
      const [method, parameters] = pick([
        ['update', ['o1', 'staff', { ...changes, ...stated }]],
        ['update', ['o1', 'staff', { ...changes, ...stated }]],
        ['preview', ['o1', visitor, undefined, pick([undefined, 'u1', ''])]],
        ['claim', ['o1', visitor, 'u1', often(stated.expectedRevision, [undefined])]],
      ]);
      const Original = originalOffers.StorageOfferRepository;
      const expected = await compareWith(Original, offers.StorageOfferRepository, method, parameters, () => scripted);
      outcomes.add(`${method}: ${expected.error?.[2] ?? describeClaim(expected.value)}`);
    }
    expect([...outcomes].sort()).toEqual([
      'claim: This request already issued different credits. Reload the balance.',
      'claim: already_claimed',
      'claim: already_granted',
      'claim: claimed a credit',
      'claim: claimed an entitlement',
      'claim: closed',
      'claim: disabled',
      'claim: ineligible',
      'claim: link_changed',
      'claim: link_required',
      'claim: offer_changed',
      'preview: already_claimed',
      'preview: already_granted',
      'preview: available',
      'preview: closed',
      'preview: disabled',
      'preview: ineligible',
      'preview: link_changed',
      'preview: link_required',
      'update: Choose a future credit expiry',
      'update: Choose an end date in the future',
      'update: Claim count changed. Review the offer again.',
      'update: Credit offers can only change the terms of future credits',
      'update: Eligible grants changed. Review the offer again.',
      'update: Existing grants can only receive an increase or extension with the same subscription terms',
      'update: No changes to save',
      'update: Offer changed. Reload and review the latest terms.',
      'update: Storage offer not found',
      'update: This offer is no longer open',
      'update: saved',
    ]);
  });
});

const asClass = (run) =>
  class {
    constructor(db) {
      this.run = (...parameters) => run(db, ...parameters);
    }
  };

describe('billing repositories inside a transaction', () => {
  fakeClock();

  const audit = { action: 'family.lift-wait', userId: 'u1', detail: {} };
  const compareInside = (Original, Ported, use, answer) => {
    const inside = (Repository) => asClass((db) => db.transaction().execute((trx) => use(Repository, db, trx)));
    return compareWith(inside(Original), inside(Ported), 'run', [], answer);
  };

  it('joins the open transaction', async () => {
    const [Original, Ported] = [originalOffers.StorageOfferRepository, offers.StorageOfferRepository];
    const { statements } = await compareInside(
      Original,
      Ported,
      (Repository, db, trx) => new Repository(db).preview('o1', member, trx, 'u1'),
      () => offerAnswers(),
    );
    expect(statements[1][0]).toContain('for update');

    await compareInside(
      OriginalAccounts,
      BillingAccountRepository,
      (Repository, _, trx) => new Repository(trx).getOrCreateMembership('u1'),
      createdMembership,
    );
    await compareInside(
      OriginalSubscriptions,
      BillingSubscriptionRepository,
      (Repository, _, trx) => new Repository(trx).inactivatePaymentFailed(at, 'why'),
      () => [{ id: 's1' }],
    );
  });

  it('refuses to open another one', async () => {
    for (const [Original, Ported, use] of [
      [OriginalAccounts, BillingAccountRepository, (accounts) => accounts.liftRejoinWait('u1', at, audit)],
      [
        originalOffers.StorageOfferRepository,
        offers.StorageOfferRepository,
        (repository) => repository.claim('o1', member, 'u1'),
      ],
      [
        originalOffers.StorageOfferRepository,
        offers.StorageOfferRepository,
        (repository) => repository.update('o1', 'staff', change),
      ],
    ]) {
      const { error } = await compareInside(
        Original,
        Ported,
        (Repository, _, trx) => use(new Repository(trx)),
        () => [],
      );
      expect(error[2]).toContain('not supported');
    }
  });
});

describe('billing repository functions', () => {
  fakeClock();

  it('counts the entitled users with one statement', async () => {
    expect(entitlements.countEntitledUsers).not.toBe(originalEntitlements.countEntitledUsers);
    for (const answer of [[{ count: '7' }], []]) {
      await compareWith(
        asClass(originalEntitlements.countEntitledUsers),
        asClass(entitlements.countEntitledUsers),
        'run',
        [at],
        () => answer,
      );
    }
  });

  it('runs transactions as the original', async () => {
    expect(transaction.inTransaction).not.toBe(originalTransaction.inTransaction);
    const operation = (outcomes) => {
      let attempt = 0;
      return async (db) => {
        await db.selectFrom('users').select('id').execute();
        const outcome = outcomes[Math.min(attempt++, outcomes.length - 1)];
        if (outcome?.thrown) {
          throw outcome.thrown;
        }
        return outcome;
      };
    };
    const deadlock = { thrown: failure('40P01') };
    const nested = (inTransaction) =>
      asClass((db, outcomes, options) =>
        db.transaction().execute((trx) => inTransaction(trx, operation(outcomes), options)),
      );
    const plain = (inTransaction) =>
      asClass((db, outcomes, options) => inTransaction(db, operation(outcomes), options));
    for (const wrap of [plain, nested]) {
      for (const options of [undefined, {}, { retryDeadlocks: false }, { retryDeadlocks: true }]) {
        for (const outcomes of [
          ['done'],
          [undefined],
          [deadlock, { value: 1 }],
          [deadlock, deadlock, null],
          [deadlock],
          [deadlock, { thrown: failure('23505') }],
        ]) {
          await compareWith(
            wrap(originalTransaction.inTransaction),
            wrap(transaction.inTransaction),
            'run',
            [outcomes, options],
            () => [],
          );
        }
      }
    }
  });

  it('judges offers as the original', () => {
    const now = new Date(5000);
    const entries = [{}, {}];
    for (const editHistory of [null, undefined, { entries: [] }, { entries }]) {
      expect(offers.revision({ editHistory })).toBe(originalOffers.revision({ editHistory }));
    }
    for (const editHistory of [{}, { entries: null }]) {
      const message = thrownBy(() => originalOffers.revision({ editHistory }));
      expect(message).toMatch('Cannot read properties of');
      expect(thrownBy(() => offers.revision({ editHistory }))).toBe(message);
    }
    for (const candidate of [
      undefined,
      offer,
      { ...offer, closedAt: at },
      { ...offer, endsAt: now },
      { ...offer, endsAt: new Date(4999) },
      { ...offer, endsAt: new Date(5001) },
      ...[4999, 5000, 5001].map((time) => ({ ...creditOffer, creditExpiresAt: new Date(time) })),
    ]) {
      expect(offers.isOpen(candidate, now)).toBe(originalOffers.isOpen(candidate, now));
    }
  });
});
