import { AnnouncementRepository as OriginalAnnouncements } from '@oracle/repositories/announcement.repository.ts';
import { BillingDashboardRepository as OriginalDashboard } from '@oracle/repositories/billingDashboard.repository.ts';
import { BillingMetricsRepository as OriginalMetrics } from '@oracle/repositories/billingMetrics.repository.ts';
import { BillingNoticeRepository as OriginalNotices } from '@oracle/repositories/billingNotice.repository.ts';
import { BillingUsageRepository as OriginalUsage } from '@oracle/repositories/billingUsage.repository.ts';
import { EmailAudienceRepository as OriginalAudience } from '@oracle/repositories/emailAudience.repository.ts';
import { EmailCampaignRepository as OriginalCampaigns } from '@oracle/repositories/emailCampaign.repository.ts';
import { EmailSuppressionRepository as OriginalSuppressions } from '@oracle/repositories/emailSuppression.repository.ts';
import { StorageCreditRepository as OriginalCredits } from '@oracle/repositories/storageCredit.repository.ts';
import { sql } from 'kysely';
import { AnnouncementRepository } from 'src/repositories/announcement.repository.js';
import { BillingDashboardRepository } from 'src/repositories/billingDashboard.repository.js';
import { BillingMetricsRepository } from 'src/repositories/billingMetrics.repository.js';
import { BillingNoticeRepository } from 'src/repositories/billingNotice.repository.js';
import { BillingUsageRepository } from 'src/repositories/billingUsage.repository.js';
import { EmailAudienceRepository } from 'src/repositories/emailAudience.repository.js';
import { EmailCampaignRepository } from 'src/repositories/emailCampaign.repository.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { StorageCreditRepository } from 'src/repositories/storageCredit.repository.js';
import { compareInDatabase, seededUuid } from '../../js/database.mjs';
import { randomSource } from '../../js/random.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PEOPLE = 60;
const NOW = new Date(Date.UTC(2026, 1, 15, 12));

const day = (offset) => new Date(Date.UTC(2026, 1, 15) + offset * DAY);
const dayName = (offset) => day(offset).toISOString().slice(0, 10);
const user = (index) => seededUuid(1, index);
const customer = (index) => seededUuid(2, index);
const subscription = (index) => seededUuid(3, index);
const usageRecord = (index) => seededUuid(4, index);
const entitlement = (index) => seededUuid(5, index);
const offer = (index) => seededUuid(6, index);
const connection = (index) => seededUuid(7, index);
const repository = (index) => seededUuid(8, index);
const announcement = (index) => seededUuid(9, index);
const group = (index) => seededUuid(10, index);
const campaign = (index) => seededUuid(11, index);
const recipient = (index) => seededUuid(12, index);
const suppression = (index) => seededUuid(13, index);
const account = (index) => seededUuid(14, index);
const credit = (index) => seededUuid(15, index);
const creditDay = (index) => seededUuid(16, index);
const nobody = seededUuid(99, 1);

const audience = {
  allUsers: true,
  includeDisabled: false,
  userIds: [user(1)],
  emails: ['ünï"\\@futo.org'],
  featureFlags: ['billing'],
  connectionTypes: [],
  allowlistPending: false,
};
const range = (length) => Array.from({ length }, (_, index) => index);
const everyone = range(PEOPLE).map((index) => user(index));

const seedPeople = async (db, { next, pick }) => {
  await db
    .insertInto('users')
    .values(
      range(PEOPLE).map((index) => ({
        id: user(index),
        sub: `sub-${index}`,
        name: `Person ${index}`,
        email: index % 7 === 0 ? `Person${index}@Example.COM` : `person${index}@${pick(['futo.org', 'example.com'])}`,
        disabled: index % 11 === 3,
      })),
    )
    .execute();
  await db
    .insertInto('connections')
    .values(
      range(PEOPLE).map((index) => ({
        id: connection(index),
        userId: user(Math.floor(index / 2)),
        type: pick(['immich', 'restic']),
        name: `c${index}`,
        clientName: `c${index}`,
      })),
    )
    .execute();
  await db
    .insertInto('connectionMetrics')
    .values(
      range(PEOPLE - 5).map((index) => ({
        connectionId: connection(index),
        sizeBytes: Math.floor(next() * 9e12),
        objectCount: index,
        billableBytes: index === 0 ? '9007199254740993' : Math.floor(next() * 9e12),
        repositoryCount: 1,
      })),
    )
    .execute();
  await db
    .insertInto('billingAccounts')
    .values(range(6).map((index) => ({ id: account(index), ownerId: user(index * 5) })))
    .execute();
  await db
    .insertInto('billingAccountMembers')
    .values(
      range(24).map((index) => ({
        billingAccountId: account(index % 6),
        userId: index < 6 ? user(index * 5) : user(30 + index),
      })),
    )
    .execute();
  await db
    .insertInto('billingAccountMemberHistory')
    .values(
      range(80).map(() => ({
        userId: pick(everyone.slice(0, 12)),
        ownerId: pick(everyone.slice(0, 4)),
        joinedAt: day(-pick([30, 20, 20, 10])),
        leftAt: pick([null, day(-5), day(5)]),
      })),
    )
    .execute();
};

const seedSubscriptions = async (db, { pick, next }) => {
  await db
    .insertInto('billingCustomers')
    .values(
      range(50).map((index) => ({
        id: customer(index),
        userId: index % 9 === 4 ? null : user(index),
        provider: 'stripe',
        providerCustomerId: `cus_${index}`,
      })),
    )
    .execute();
  const subscriptions = range(120).map((index) => {
    const status = pick(['new', 'active', 'active', 'inactive']);
    const ended = index >= 50;
    return {
      id: subscription(index),
      billingCustomerId: customer(index % 50),
      provider: 'stripe',
      providerSubscriptionId: `sub_${index}`,
      providerPriceId: 'price_1',
      route: pick(['provider_merchant', 'self_managed']),
      status: ended ? 'inactive' : status,
      currency: pick(['usd', 'eur']),
      startedAt: day(-pick([60, 90, 90, 120]) - (ended ? 30 : 0)),
      currentPeriodStart: day(-pick([10, 20])),
      currentPeriodEnd: day(pick([5, 10, 10, 20])),
      cancelAt: pick([null, null, day(5), day(10)]),
      endedAt: ended ? day(-pick([1, 10, 40])) : null,
      inactiveReason: ended || status === 'inactive' ? pick(['payment_failed', 'cancelled', null]) : null,
      billingCountry: pick([null, 'FR']),
      paymentFailedAt: pick([null, null, day(-3), day(-4)]),
      syncedAt: day(0),
      createdAt: day(-60),
    };
  });
  await db.insertInto('billingSubscriptions').values(subscriptions).execute();
  await db
    .insertInto('billingStatusChanges')
    .values(
      range(200).map(() => ({
        billingSubscriptionId: subscription(Math.floor(next() * 110)),
        fromStatus: pick([null, 'new', 'active']),
        toStatus: pick(['active', 'inactive']),
        reason: 'webhook',
        changedAt: sql`${day(-Math.floor(next() * 40))}::timestamptz + ${pick([0, 1, 120, 999_999])}::int * interval '1 microsecond'`,
      })),
    )
    .execute();
  await db
    .insertInto('billingStatements')
    .values(
      range(150).map((index) => ({
        billingSubscriptionId: subscription(index % 60),
        provider: 'stripe',
        providerInvoiceId: `in_${index}`,
        status: pick(['open', 'paid', 'paid', 'uncollectible', 'void']),
        periodStart: day(-pick([40, 50, 60])),
        periodEnd: day(-pick([10, 20, 30])),
        megabyteMonths: 5,
        subtotal: 10,
        tax: 0,
        total: pick([0, 0, 1200, -5, '9007199254740993']),
        currency: pick(['usd', 'eur']),
        documentUrl: pick([null, 'https://invoice.test/1']),
        syncedAt: day(0),
        paidAt: pick([null, day(-3), day(-30)]),
      })),
    )
    .execute();
  await db
    .insertInto('billingUsageRecords')
    .values(
      range(200).map((index) => ({
        id: usageRecord(index),
        billingSubscriptionId: subscription(index % 40),
        day: day(-Math.floor(index / 40) * 3),
        userIds: index % 5 === 0 ? [] : [user(index % 40), user(41)],
        billableBytes: index === 3 ? '9007199254740993' : Math.floor(next() * 9e12),
        megabyteMonths: Math.floor(next() * 9e6),
        unitAmountDecimal: pick(['0.0005', '0.0006']),
        currency: 'usd',
        reportedAt: pick([null, null, day(0)]),
        reportAttempts: pick([0, 0, 1, 4]),
        lastReportError: pick([null, null, 'refused "twice"']),
        createdAt: day(-pick([1, 2])),
        entitled: pick([true, false]),
      })),
    )
    .execute();
  await db
    .insertInto('billingNotices')
    .values(
      range(90).map((index) => ({
        userId: user(index % 20),
        kind: pick(['enabled', 'reminder', 'payment_failed', 'cancellation_ended']),
        reference: `reference ${index}`,
        createdAt: day(-pick([1, 2, 3, 30])),
      })),
    )
    .execute();
};

const seedStorage = async (db, { pick, next }) => {
  await db
    .insertInto('storageOffers')
    .values(
      range(3).map((index) => ({
        id: offer(index),
        name: `Offer ${index}`,
        roleIds: ['role'],
        discordUserIds: [],
        freeGigabytes: 100,
        requiresSubscription: false,
        keepMinimum: false,
        createdBy: 'admin',
      })),
    )
    .execute();
  await db
    .insertInto('billingEntitlements')
    .values(
      range(70).map((index) => {
        const requiresSubscription = pick([true, false]);
        const domain = index >= 66 ? pick(['futo.org', 'example.com']) : null;
        return {
          id: entitlement(index),
          userId: domain ? null : user(index % 50),
          domain,
          endsAt: pick([null, null, day(-1), day(30)]),
          revokedAt: index % 13 === 5 ? day(-1) : null,
          reason: 'beta',
          createdBy: 'admin',
          createdAt: day(-pick([1, 10, 10, -10])),
          freeGigabytes: domain ? null : pick([null, 1, 500, 9_007_199]),
          requiresSubscription,
          keepMinimum: requiresSubscription && pick([true, false]),
        };
      }),
    )
    .execute();
  await db
    .insertInto('storageOfferClaims')
    .values(
      range(30).map((index) => ({
        entitlementId: index % 10 === 9 ? null : entitlement(index),
        offerId: offer(index % 2),
        userId: user(index),
        discordUserId: `discord-${index}`,
        claimedAt: day(-1),
      })),
    )
    .execute();
  await db
    .insertInto('repositories')
    .values(
      range(40).map((index) => ({
        id: repository(index),
        userId: user(Math.floor(index / 2)),
        worm: false,
        name: `r${index}`,
        storageClusterCode: pick(['local', 'eu']),
        connectionId: connection(index),
      })),
    )
    .execute();
  await db
    .insertInto('repositoryMeter')
    .values(
      range(30).map((index) => ({
        repositoryId: repository(index),
        sizeBytes: 1,
        objectCount: 1,
        timestamp: day(-pick([1, 2])),
        storageClusterCode: pick(['local', 'eu']),
      })),
    )
    .execute();
  await db
    .insertInto('repositoryMeterHistory')
    .values(
      range(300).map(() => {
        const index = Math.floor(next() * 40);
        return {
          repositoryId: repository(index),
          sizeBytes: pick(['9007199254740993', 0, 12]),
          objectCount: Math.floor(next() * 100),
          timestamp: new Date(day(-pick([1, 2, 3, 40])).getTime() + pick([0, 0, 1, HOUR])),
          userId: user(Math.floor(index / 2)),
          connectionId: connection(index),
          connectionType: pick(['immich', 'restic']),
        };
      }),
    )
    .execute();
};

const CREDIT_HOLDERS = 25;

const seedCredits = async (db, { pick, next }) => {
  await db
    .insertInto('storageOffers')
    .values(
      range(3).map((index) => ({
        id: offer(10 + index),
        name: `Credits ${index}`,
        roleIds: ['role'],
        discordUserIds: [],
        freeGigabytes: 500,
        requiresSubscription: false,
        keepMinimum: false,
        isCredit: true,
        creditExpiresAt: pick([null, day(30)]),
        createdBy: 'admin',
      })),
    )
    .execute();
  await db
    .insertInto('storageCredits')
    .values(
      range(80).map((index) => ({
        id: credit(index),
        userId: user(index % CREDIT_HOLDERS),
        source: index < 20 ? 'offer' : pick(['staff', 'staff', 'purchase']),
        reference: `reference ${index}`,
        megabyteMonths: index === 21 ? '9007199254740993' : pick([1000, 500_000, 3_000_000]),
        reason: 'gift',
        createdBy: 'admin',
        createdAt: day(-pick([1, 10, 10, -3])),
        endsAt: pick([null, null, day(-1), day(2), day(30)]),
        revokedAt: index % 13 === 5 ? day(-1) : null,
      })),
    )
    .execute();
  await db
    .insertInto('storageOfferClaims')
    .values(
      range(20).map((index) => ({
        creditId: credit(index),
        offerId: offer(10 + (index % 2)),
        userId: user(index),
        discordUserId: `discord-${index}`,
        claimedAt: day(-1),
      })),
    )
    .execute();
  const days = range(60).map((index) => {
    const holder = index % (CREDIT_HOLDERS - 5);
    return {
      id: creditDay(index),
      userId: user(holder),
      day: day(-Math.floor(index / 20) * 2 - (holder % 3)),
      userIds: [user(holder), user(50)],
      usageRecordId: index % 7 === 3 ? usageRecord(index) : null,
      periodStart: day(-10),
      periodEnd: day(pick([-1, 1, 18, 18])),
      anchorDay: pick([5, 31]),
      byteDays: pick(['0', '9007199254740993', '14000000000000']),
      required: pick([0, 500_000]),
      funded: pick([0, 500_000, 500_000, 900_000]),
    };
  });
  await db.insertInto('storageCreditDays').values(days).execute();
  await db
    .insertInto('storageCreditDebits')
    .values(
      range(80).flatMap((index) =>
        days
          .filter(({ userId }) => userId === user(index % CREDIT_HOLDERS) && next() < 0.4)
          .map(({ id }) => ({ creditId: credit(index), dayId: id, megabyteMonths: pick([1, 300, 250_000]) })),
      ),
    )
    .execute();
  await sql`update "billingUsageRecords" set "creditFunded" = ("megabyteMonths" / 2)::bigint
    where "megabyteMonths" % 3 = 0`.execute(db);
};

const seedMail = async (db, { pick }, startedAt) => {
  const fromStart = (hours) => new Date(startedAt + hours * HOUR);
  await db
    .insertInto('testingGroups')
    .values([
      { id: group(0), name: 'alpha', stage: 'alpha', flags: ['billing', 'a,"b"'] },
      { id: group(1), name: 'beta', stage: 'beta', flags: [] },
      { id: group(2), name: 'none', stage: null, flags: ['other'] },
    ])
    .execute();
  await db
    .insertInto('testingGroupMembers')
    .values(range(30).map((index) => ({ testingGroupId: group(index % 3), userId: user(index), addedBy: 'admin' })))
    .execute();
  await db
    .insertInto('userFeatureFlagOverride')
    .values(
      range(40)
        .filter((index) => index % 3 !== 1)
        .map((index) => ({ userId: user(index), flag: 'billing', value: pick([true, false]), setBy: 'admin' })),
    )
    .execute();
  await db
    .insertInto('announcements')
    .values(
      range(24).map((index) => ({
        id: announcement(index),
        title: `Title ${index}`,
        body: 'Body',
        severity: 'info',
        dismissable: true,
        showSignedOut: index % 2 === 0,
        linkUrl: pick([null, 'https://futo.org']),
        expiresAt: fromStart(index % 5 === 4 ? -3 : 3),
        apps: pick([[], [], ['web'], ['web', 'immich']]),
        connectionTypes: pick([[], [], ['restic'], ['immich', 'restic']]),
        featureFlags: pick([[], [], ['billing'], ['a,"b"', String.raw`c\d`]]),
        testingGroupIds: pick([[], [], [group(0)], [group(1), group(2)]]),
        createdBy: 'admin',
        createdAt: day(-pick([1, 2, 3])),
        updatedAt: day(-1),
      })),
    )
    .execute();
  await db
    .insertInto('emailCampaigns')
    .values(
      range(14).map((index) => ({
        id: campaign(index),
        stage: ['draft', 'scheduled', 'dispatched'][index % 3],
        category: pick([null, 'marketing', 'transactional']),
        subject: `Subject ${index}`,
        markdown: '# Hi',
        preview: pick([null, 'Soon']),
        audience,
        createdBy: 'admin',
        recipientCount: 0,
        createdAt: sql`${day(-Math.floor(index / 4))}::timestamptz + ${index % 2}::int * interval '300 microseconds'`,
        scheduledAt: index % 3 === 1 ? fromStart(index === 10 ? 4 : -index) : null,
        updatedAt: day(-1),
        completedAt: index === 5 ? day(-1) : null,
        leaseOwner: index === 7 || index === 8 ? 'someone' : null,
        leaseExpiresAt: index === 7 ? fromStart(2) : index === 8 ? fromStart(-2) : null,
      })),
    )
    .execute();
  await db
    .insertInto('emailCampaignRecipients')
    .values(
      range(120).map((index) => ({
        id: recipient(index),
        campaignId: campaign([1, 2, 5, 8][index % 4]),
        userId: index < PEOPLE ? user(index) : null,
        email: index % 6 === 0 ? `Mixed${index}@futo.org` : `mail${index}@futo.org`,
        name: `Person ${index}`,
        inviteCode: index % 8 === 1 ? `CODE${index}` : null,
        status: index % 4 === 1 ? 'pending' : pick(['pending', 'sent', 'failed', 'suppressed']),
        error: pick([null, '429: slow']),
        batchKey: index % 4 === 2 && index < 20 ? 'crashed batch' : null,
        sentAt: pick([null, day(-1)]),
      })),
    )
    .execute();
  await db
    .insertInto('emailSuppressions')
    .values(
      range(30).map((index) => ({
        id: suppression(index),
        email: index % 6 === 0 ? `mixed${index * 2}@futo.org` : `mail${index}@futo.org`,
        reason: pick(['bounced', 'complained', 'unsubscribed']),
        source: 'webhook',
        detail: pick([null, '100%_sure']),
        createdAt: sql`${day(-Math.floor(index / 6))}::timestamptz + ${index % 3}::int * interval '300 microseconds'`,
      })),
    )
    .execute();
  await db
    .insertInto('userAllowlist')
    .values(
      range(20).map((index) => ({
        email: index % 5 === 4 ? null : pick([`PERSON${index}@futo.org`, `Waiting${index}@futo.org`]),
        inviteCode: `CODE${index}`,
        inviteUsed: index % 4 === 3,
        inviteEmailSentAt: index === 1 ? day(-9) : null,
      })),
    )
    .execute();
  await db
    .insertInto('userAllowlist')
    .values([
      { email: 'twice@futo.org', inviteCode: 'FIRST' },
      { email: 'Twice@futo.org', inviteCode: 'SECOND' },
    ])
    .execute();
};

const seed = async (db, startedAt) => {
  const random = randomSource(2026);
  await seedPeople(db, random);
  await seedSubscriptions(db, random);
  await seedStorage(db, random);
  await seedMail(db, random, startedAt);
  await seedCredits(db, random);
};

const calls =
  (...steps) =>
  async (step) => {
    for (const parameters of steps) {
      await step(...parameters);
    }
  };

const dashboard = {
  Original: OriginalDashboard,
  Ported: BillingDashboardRepository,
  scenarios: {
    'reads the same': {
      scenario: calls(
        ['getSubscriptionCounts', day(-15)],
        ['countCustomers'],
        ['countEntitledUsers', NOW],
        ['countEntitledUsers', new Date(0)],
        ['getCurrentPeriodUsage'],
        ['getStatementTotals', day(-15)],
        ...[0, 1, 7, 500].flatMap((limit) => [
          ['getOutstandingStatements', limit],
          ['getPaymentFailures', limit],
          ['getUnreportedUsage', day(-5), limit],
          ['getUnreportedUsage', new Date(0), limit],
          ['getRenewals', day(5), day(10), limit],
          ['getCancellations', day(-15), limit],
          ['getRecentNotices', limit],
          ['getCarryCandidates', limit, 0],
          ['getCarryCandidates', limit, 3],
        ]),
        ['getCarryCandidates', 5, 5000],
        ['getUnreportedUsageSummary', day(-5)],
        ['getStoppedSubscriptions', day(-15)],
        ['getStoppedSubscriptions', day(-400)],
        ['getFamilyPayers', everyone],
        ['getFamilyPayers', []],
        ['getCreditHolderIds', everyone],
        ['getCreditHolderIds', [user(1), user(1), user(CREDIT_HOLDERS + 1), nobody]],
        ['getCreditHolderIds', []],
        ['getLatestSubscriptions', everyone],
        ['getLatestSubscriptions', [nobody]],
        ['getLatestNotices', everyone],
        ['getNoticeCounts', day(-2)],
        ['getNoticeCounts', day(9)],
      ),
    },
    'fails the same': {
      scenario: calls(
        ['getOutstandingStatements', -1],
        ['getCarryCandidates', 1, -1],
        ['getFamilyPayers', ['nonsense']],
        ['getCreditHolderIds', ['nonsense']],
        ['getSubscriptionCounts', new Date(Number.NaN)],
      ),
    },
  },
};

const emptyBilling = async (db) => {
  await sql`truncate "billingStatusChanges", "billingStatements", "billingUsageRecords", "billingNotices",
    "billingSubscriptions", "billingCustomers", "billingEntitlements", "storageOffers", "storageOfferClaims",
    "storageOfferGrantHistory", "repositoryMeter", "storageCredits", "storageCreditDays" cascade`.execute(db);
};

const onEmptyTables =
  (...steps) =>
  async (step, db) => {
    await emptyBilling(db);
    await calls(...steps)(step);
  };

dashboard.scenarios['reads empty tables the same'] = {
  scenario: onEmptyTables(
    ['getSubscriptionCounts', NOW],
    ['countCustomers'],
    ['countEntitledUsers', NOW],
    ['getCurrentPeriodUsage'],
    ['getStatementTotals', NOW],
    ['getOutstandingStatements', 5],
    ['getPaymentFailures', 5],
    ['getUnreportedUsageSummary', NOW],
    ['getUnreportedUsage', NOW, 5],
    ['getLatestSubscriptions', everyone],
    ['getRecentNotices', 5],
  ),
};

const metrics = {
  Original: OriginalMetrics,
  Ported: BillingMetricsRepository,
  scenarios: {
    'reads the same': {
      scenario: calls(
        ['countOpenSubscriptionsByState'],
        ['countEndedSubscriptions', day(-15)],
        ['countUpcoming', day(5), day(10)],
        ['countCustomers'],
        ['countEntitledUsers', NOW],
        ['freeStorage', NOW, 5_000_000_000],
        ['freeStorage', NOW, 0],
        ['freeStorage', new Date(0), 1],
        ['storageCredits', NOW],
        ['storageCredits', day(2)],
        ['storageCredits', new Date(0)],
        ['sumOutstandingStatements'],
        ['sumRecentStatements', day(-20), day(-3)],
        ['getUsageReportingHealth'],
        ['countNoticesByKind', day(-2)],
        ['getOpenSubscriptions'],
        ['freeStorage', NOW, 0.5],
      ),
    },
    'reads empty tables the same': {
      scenario: onEmptyTables(
        ['countOpenSubscriptionsByState'],
        ['countUpcoming', NOW, day(9)],
        ['countCustomers'],
        ['countEntitledUsers', NOW],
        ['freeStorage', NOW, 5],
        ['storageCredits', NOW],
        ['sumOutstandingStatements'],
        ['getUsageReportingHealth'],
        ['getOpenSubscriptions'],
      ),
    },
  },
};

const newUsage = {
  billingSubscriptionId: subscription(41),
  day: dayName(1),
  userIds: [user(1), user(2)],
  billableBytes: 9_007_199_254_740_991,
  entitled: true,
  megabyteMonths: 33,
  unitAmountDecimal: '0.0005',
  currency: 'usd',
};

const usage = {
  Original: OriginalUsage,
  Ported: BillingUsageRepository,
  scenarios: {
    'reads the same': {
      scenario: calls(
        ['getSubscriptionsToRecord', day(-15)],
        ...range(5).flatMap((index) => [
          ['getFamilyStays', user(index), day(-5)],
          ['getFamilyStays', user(index), day(0)],
          ['getFamilyUserIdsDuring', user(index), day(-5), day(-10)],
          ['getFamilyUserIdsDuring', user(index), day(0), day(1)],
        ]),
        ...range(7).map((index) => ['getBilledUserIds', dayName(-index)]),
        ['getBilledUserIds', '2020-01-01'],
        ['getStorageClusterCodes', everyone],
        ['getStorageClusterCodes', []],
        ['getLatestMeterReadings'],
        ['getRepositoryReadings', everyone, day(-2), day(-1), day(-30)],
        ['getRepositoryReadings', everyone, day(0), day(1), day(-60)],
        ['getRepositoryReadings', [], day(0), day(1), day(-60)],
        ...range(12).map((index) => ['getUsageRecords', subscription(index), dayName(-15), dayName(1)]),
        ['getUsageRecords', subscription(3), dayName(-9), dayName(0)],
        ['getUsageRecords', subscription(3), dayName(0), dayName(-9)],
        ['getUnreportedUsage'],
      ),
    },
    'writes the same': {
      tables: ['billingUsageRecords'],
      scenario: calls(
        ['createUsageRecord', newUsage],
        ['createUsageRecord', { ...newUsage, currency: 'eur' }],
        ['createUsageRecord', { ...newUsage, day: dayName(2), userIds: [], reportedAt: NOW, reportAttempts: 7 }],
        ['createUsageRecord', { ...newUsage, billingSubscriptionId: nobody }],
        ['createUsageRecord', { ...newUsage, day: 'yesterday' }],
        ['createUsageRecord', { ...newUsage, day: dayName(3), userIds: ['nonsense'] }],
        ['markUsageReported', [usageRecord(1), usageRecord(2), nobody], NOW],
        ['markUsageReported', [], NOW],
        ['markUsageReportFailed', usageRecord(3), 'it\'s "refused"\n'],
        ['markUsageReportFailed', nobody, 'x'],
        ['markUsageReportFailed', 'nonsense', 'x'],
      ),
    },
    'reads empty tables the same': {
      scenario: onEmptyTables(['getSubscriptionsToRecord', NOW], ['getLatestMeterReadings'], ['getUnreportedUsage']),
    },
  },
};

const notices = {
  Original: OriginalNotices,
  Ported: BillingNoticeRepository,
  scenarios: {
    'reads the same': {
      scenario: calls(
        ['getNotices', ['enabled', 'reminder']],
        ['getNotices', []],
        ['getSubscriptionsToNotify', day(-15)],
        ['getSubscriptionsToNotify', day(-400)],
      ),
    },
    'writes the same': {
      tables: ['billingNotices'],
      scenario: calls(
        ['record', user(1), 'enabled', 'billing', NOW],
        ['record', user(1), 'enabled', 'billing', day(3)],
        ['record', user(1), 'reminder', 'billing', day(3)],
        ['record', nobody, 'reminder', 'billing', NOW],
        ['record', 'nonsense', 'reminder', 'billing', NOW],
      ),
    },
  },
};

const newCredit = {
  userId: user(1),
  source: 'staff',
  reference: 'request 1',
  megabyteMonths: 500_000,
  reason: "it's a gift",
  createdBy: 'admin',
  createdAt: day(-1),
  endsAt: null,
};

const meter = { userId: user(2), day: day(1), userIds: [user(2), user(50)], excessBytes: 9e12 };
const nextRecord = {
  billingSubscriptionId: subscription(3),
  day: day(3),
  userIds: [user(3)],
  billableBytes: 9e12,
  entitled: false,
  megabyteMonths: 4_000_000,
  unitAmountDecimal: '0.0005',
  currency: 'usd',
};
const nextPeriod = { periodStart: day(-10), periodEnd: day(18), anchorDay: 5 };

const credits = {
  Original: OriginalCredits,
  Ported: StorageCreditRepository,
  scenarios: {
    'reads the same': {
      scenario: calls(
        ['payers'],
        ...range(CREDIT_HOLDERS + 1).flatMap((index) => [
          ['balances', user(index), NOW],
          ['balances', user(index), day(-3)],
          ['balances', user(index), day(4)],
          ['balances', user(index), NOW, () => Promise.resolve(3e12)],
          ['balances', user(index), NOW, () => Promise.resolve(0)],
        ]),
        ['balances', 'nonsense', NOW],
      ),
    },
    'reads empty tables the same': {
      scenario: onEmptyTables(['payers'], ['balances', user(1), NOW]),
    },
    'writes the same': {
      tables: ['storageCredits'],
      scenario: calls(
        ['issue', newCredit],
        ['issue', newCredit],
        ['issue', { ...newCredit, megabyteMonths: 500_001 }],
        ['issue', { ...newCredit, endsAt: day(9) }],
        ['issue', { ...newCredit, source: 'purchase', endsAt: day(9) }],
        ['issue', { ...newCredit, source: 'purchase', endsAt: day(9) }],
        ['issue', { ...newCredit, reference: 'request 2', megabyteMonths: 0 }],
        ['issue', { ...newCredit, reference: 'request 3', userId: nobody }],
        ...range(60).map((index) => ['revoke', user(index % CREDIT_HOLDERS), credit(index), 'admin']),
        ['revoke', user(1), nobody, 'admin'],
        ['revoke', user(1), 'nonsense', 'admin'],
      ),
    },
    'records days the same': {
      tables: ['storageCreditDays', 'storageCreditDebits', 'billingUsageRecords'],
      scenario: calls(
        ...range(CREDIT_HOLDERS).flatMap((index) => [
          ['record', { ...meter, userId: user(index) }],
          ['record', { ...meter, userId: user(index), day: day(2), excessBytes: index * 5e12 }],
        ]),
        ['record', meter],
        ['record', { ...meter, day: day(18), excessBytes: 0 }],
        ['record', { ...meter, day: day(20) }],
        ['record', { ...meter, userId: nobody }],
        ['record', { ...meter, day: day(25), userIds: ['nonsense'] }],
        ['record', { ...meter, userId: user(3), day: day(3) }, { period: nextPeriod, record: nextRecord }],
        ['record', { ...meter, userId: user(3), day: day(3) }, { period: nextPeriod, record: nextRecord }],
        [
          'record',
          { ...meter, userId: user(4), day: day(3) },
          { period: nextPeriod, record: { ...nextRecord, billingSubscriptionId: subscription(4) } },
        ],
        [
          'record',
          { ...meter, userId: user(5), day: day(4) },
          { period: nextPeriod, record: { ...nextRecord, billingSubscriptionId: nobody } },
        ],
      ),
    },
  },
};

const emails = range(PEOPLE).map((index) => `person${index}@example.com`);

const audiences = {
  Original: OriginalAudience,
  Ported: EmailAudienceRepository,
  scenarios: {
    'reads the same': {
      scenario: calls(
        ...[true, false].flatMap((includeDisabled) => [
          ['allUsers', includeDisabled],
          ['usersWithConnectionTypes', ['restic'], includeDisabled],
          ['usersWithConnectionTypes', [], includeDisabled],
          ...['billing', 'a,"b"', 'other', 'unknown'].flatMap((flag) => [
            ['usersWithFlag', flag, true, ['alpha'], includeDisabled],
            ['usersWithFlag', flag, false, ['alpha', 'beta'], includeDisabled],
            ['usersWithFlag', flag, false, [], includeDisabled],
          ]),
        ]),
        ['usersByIds', [user(3), user(1), user(3), nobody]],
        ['usersByIds', []],
        ['usersByIds', ['nonsense']],
        ['usersByEmails', emails],
        ['usersByEmails', []],
        ['allowlistPending'],
        ['pendingInviteCodes', [...range(20).flatMap((i) => [`person${i}@futo.org`, `waiting${i}@futo.org`])]],
        ['pendingInviteCodes', ['twice@futo.org']],
        ['pendingInviteCodes', []],
        ['pendingInviteCodes', [...range(5000).map((index) => `${index}@futo.org`), 'twice@futo.org']],
      ),
    },
  },
};

const announcementFields = {
  title: 'Maintenance',
  body: 'Tonight',
  severity: 'info',
  dismissable: true,
  expiresAt: day(300),
  createdBy: 'admin',
};

const announcements = {
  Original: OriginalAnnouncements,
  Ported: AnnouncementRepository,
  scenarios: {
    'reads the same': {
      scenario: calls(
        ['list'],
        ['get', announcement(1)],
        ['get', nobody],
        ['get', 'nonsense'],
        ...['web', 'immich', 'desktop'].flatMap((app) => [
          ['listActiveFor', { app, userId: null, enabledFlags: [] }],
          ['listActiveFor', { app, userId: null, enabledFlags: ['billing'] }],
          ...range(6).map((index) => [
            'listActiveFor',
            { app, userId: user(index), enabledFlags: index % 2 ? ['a,"b"', String.raw`c\d`] : ['billing'] },
          ]),
        ]),
      ),
    },
    'writes the same': {
      tables: ['announcements'],
      scenario: calls(
        ['create', announcementFields],
        [
          'create',
          {
            ...announcementFields,
            showSignedOut: true,
            linkLabel: null,
            linkUrl: undefined,
            apps: ['a"b', String.raw`c\d`, 'e,f', '', 'NULL', '{}'],
            connectionTypes: ['restic'],
            featureFlags: [],
            testingGroupIds: [group(1)],
          },
        ],
        ['create', { ...announcementFields, testingGroupIds: ['nonsense'] }],
        ['create', { ...announcementFields, id: announcement(1) }],
        ['create', { ...announcementFields, title: null }],
        ['update', announcement(1), { title: 'New', linkUrl: null, body: undefined, apps: ['web'] }],
        ['update', announcement(2), {}],
        ['update', nobody, { title: 'New' }],
        ['delete', announcement(1)],
        ['delete', announcement(1)],
        ['delete', 'nonsense'],
      ),
    },
  },
};

const newCampaign = {
  stage: 'scheduled',
  scheduledAt: day(30),
  category: 'transactional',
  subject: 'Hi',
  markdown: '# Hi',
  preview: 'Soon',
  audience,
  createdBy: 'admin',
  recipientCount: 2,
};

const newRecipients = [
  { email: 'ada@futo.org', name: 'Ada', userId: user(1), inviteCode: null },
  { email: 'bob@futo.org', name: '', userId: null, inviteCode: 'CODE' },
];

const suppressing = ['unsubscribed', 'complained', 'bounced'];

const campaigns = {
  Original: OriginalCampaigns,
  Ported: EmailCampaignRepository,
  scenarios: {
    'reads the same': {
      scenario: calls(
        ...range(14).map((index) => ['get', campaign(index)]),
        ['get', nobody],
        ['get', 'nonsense'],
        ...[0, 1, 4, 13, 14, 15].map((limit) => ['list', { limit }]),
        ...range(14).map((index) => ['list', { limit: 3, cursor: campaign(index) }]),
        ['list', { limit: 2, stage: 'draft' }],
        ['list', { limit: 2, stage: 'dispatched', cursor: campaign(5) }],
        ['list', { limit: 2, cursor: nobody }],
        ['list', { limit: 2, cursor: 'nonsense' }],
        ['list', { limit: -2 }],
        ['list', { limit: Number.NaN }],
        ...[0, 1, 29, 30, 31].map((limit) => ['listRecipients', campaign(1), { limit }]),
        ['listRecipients', campaign(2), { limit: 5, status: 'sent' }],
        ['listRecipients', campaign(2), { limit: 5, status: 'failed', cursor: recipient(50) }],
        ['listRecipients', campaign(2), { limit: 5, cursor: recipient(5) }],
        ['listRecipients', campaign(2), { limit: 5, cursor: nobody }],
        ['listRecipients', nobody, { limit: 5 }],
        ['dueScheduled', 1],
        ['dueScheduled', 20],
      ),
    },
    'follows every page the same': {
      scenario: async (step) => {
        for (const [method, ...parameters] of [['list'], ['listRecipients', campaign(1)]]) {
          let cursor;
          do {
            const page = await step(method, ...parameters, { limit: 4, cursor });
            cursor = page.nextCursor;
          } while (cursor);
        }
      },
    },
    'edits campaigns the same': {
      tables: ['emailCampaigns', 'emailCampaignRecipients'],
      scenario: calls(
        ['create', newCampaign, newRecipients],
        ['create', { ...newCampaign, stage: 'draft', category: null, scheduledAt: null }, []],
        ['create', newCampaign, [newRecipients[0], newRecipients[0]]],
        ['create', newCampaign, [{ ...newRecipients[0], userId: nobody }]],
        ['updateDraft', campaign(0), { subject: 'New', preview: null, audience: { ...audience, emails: [] } }],
        ['updateDraft', campaign(0), {}],
        ['updateDraft', campaign(1), { subject: 'New' }],
        ['updateDraft', nobody, { subject: 'New' }],
        ['updateDraft', campaign(3), { subject: null }],
        ['finalizeDraft', campaign(0), newRecipients, { stage: 'dispatched', scheduledAt: null, revision: 1 }],
        ['finalizeDraft', campaign(0), newRecipients, { stage: 'dispatched', scheduledAt: null, revision: 2 }],
        ['finalizeDraft', campaign(3), newRecipients, { stage: 'scheduled', scheduledAt: day(9), revision: 0 }],
        [
          'finalizeDraft',
          campaign(6),
          [newRecipients[1], newRecipients[1]],
          { stage: 'dispatched', scheduledAt: null, revision: 0 },
        ],
        ['unschedule', campaign(1)],
        ['unschedule', campaign(1)],
        ['unschedule', campaign(7)],
        ['unschedule', campaign(2)],
        ['deleteUnsent', campaign(1)],
        ['deleteUnsent', campaign(7)],
        ['deleteUnsent', campaign(2)],
        ['deleteUnsent', nobody],
        ['markDispatched', campaign(4)],
        ['markDispatched', campaign(4)],
        ['markDispatched', campaign(10)],
        ['requeueFailed', campaign(5)],
        ['requeueFailed', nobody],
        ['complete', campaign(5)],
        ['complete', 'nonsense'],
      ),
    },
    'leases and delivers the same': {
      tables: ['emailCampaigns', 'emailCampaignRecipients', 'userAllowlist'],
      scenario: async (step) => {
        const owner = await step('claim', campaign(5), 120);
        await step('claim', campaign(5), 120);
        await step('claim', campaign(8), 1.5 * 3600);
        await step('claim', nobody, 120);
        await step('renew', campaign(5), owner, 600);
        await step('renew', campaign(5), 'stranger', 600);
        await step('release', campaign(5), 'stranger');
        await step('release', campaign(5), owner);
        await step('nextBatch', campaign(5), 5, suppressing);
        for (const suppressFor of [suppressing, ['bounced'], []]) {
          const batch = await step('nextBatch', campaign(2), 4, suppressFor);
          await step('nextBatch', campaign(2), 4, suppressFor);
          const [first, second, ...rest] = batch.recipients;
          await step(
            'recordOutcomes',
            rest.map(({ id }) => ({ id, providerMessageId: `message ${id}` })),
            [
              { id: first.id, error: '429: slow', keepBatch: true },
              { id: second.id, error: '422: bad', keepBatch: false },
            ],
            ['CODE0', 'CODE1', 'CODE3'],
          );
        }
        await step('recordOutcomes', [], []);
        await step(
          'recordOutcomes',
          [{ id: recipient(1), providerMessageId: 'm' }],
          [{ id: 'nonsense', error: 'x', keepBatch: false }],
        );
        await step('nextBatch', nobody, 4, suppressing);
        await step('nextBatch', campaign(1), 1000, suppressing);
        await step('nextBatch', campaign(8), -1, suppressing);
      },
    },
    'creates more recipients than one statement takes': {
      tables: ['emailCampaigns'],
      scenario: async (step, db) => {
        const many = range(2001).map((index) => ({ ...newRecipients[1], email: `${index}@futo.org` }));
        await step('create', newCampaign, many);
        await step('create', newCampaign, [...many, many[0]]);
        const next = { stage: 'dispatched', scheduledAt: null, revision: 0 };
        await step('finalizeDraft', campaign(6), [...many, many[0]], next);
        const { count } = await db
          .selectFrom('emailCampaignRecipients')
          .select(({ fn }) => fn.countAll().as('count'))
          .executeTakeFirstOrThrow();
        expect(count).toBe('2121');
      },
    },
  },
};

const suppressions = {
  Original: OriginalSuppressions,
  Ported: EmailSuppressionRepository,
  scenarios: {
    'reads the same': {
      scenario: calls(
        ...[0, 1, 29, 30, 31].map((limit) => ['list', { limit }]),
        ...range(30).map((index) => ['list', { limit: 2, cursor: suppression(index) }]),
        ['list', { limit: 5, q: 'MAIL1' }],
        ['list', { limit: 5, q: 'MAIL', cursor: suppression(10) }],
        ['list', { limit: 5, q: '%' }],
        ['list', { limit: 5, q: '_' }],
        ['list', { limit: 5, q: '\\' }],
        ['list', { limit: 5, q: '' }],
        ['list', { limit: 5, cursor: nobody }],
        ['list', { limit: 5, cursor: 'nonsense' }],
        ['reasons', 'MAIL1@futo.org'],
        ['reasons', 'nobody@futo.org'],
        ['suppressedAmong', range(40).map((index) => `mail${index}@futo.org`), ['bounced', 'complained']],
        ['suppressedAmong', ['mail1@futo.org'], []],
        ['suppressedAmong', [], ['bounced']],
      ),
    },
    'writes the same': {
      tables: ['emailSuppressions'],
      scenario: calls(
        ['add', 'New@FUTO.org', 'bounced', 'webhook', 'Mailbox full'],
        ['add', 'new@futo.org', 'bounced', 'admin'],
        ['add', 'new@futo.org', 'complained', 'admin', null],
        ['add', 'İ@futo.org', 'complained', 'admin'],
        ['remove', 'NEW@futo.org', ['bounced', 'unsubscribed']],
        ['remove', 'new@futo.org', []],
        ['delete', suppression(1)],
        ['delete', suppression(1)],
        ['delete', 'nonsense'],
      ),
    },
  },
};

compareInDatabase({
  name: 'reporting repositories',
  seed,
  repositories: [dashboard, metrics, usage, credits, notices, audiences, announcements, campaigns, suppressions],
});
