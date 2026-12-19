import { Injectable } from '@nestjs/common';
import { ExpressionBuilder, Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { BillingInactiveReason, BillingNoticeKind, BillingStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { BillingSubscription } from 'src/types/billing.js';

const OUTSTANDING_STATUSES = ['open', 'uncollectible'];

const matching = sql<string>`count(*) over ()`.as('matching');

const toCount = (value: string | number | bigint | null | undefined) => Number(value ?? 0);

const withTotal = <T extends { matching: string }>(rows: T[]) => ({
  total: toCount(rows[0]?.matching),
  items: rows.map(({ matching: _matching, ...row }) => row),
});

const isPaymentFailing = (eb: ExpressionBuilder<DB, 'billingSubscriptions'>) =>
  eb.or([
    eb('billingSubscriptions.paymentFailedAt', 'is not', null),
    eb.and([
      eb('billingSubscriptions.status', '=', BillingStatus.Inactive),
      eb('billingSubscriptions.inactiveReason', '=', BillingInactiveReason.PaymentFailed),
    ]),
  ]);

const isLatestForCustomer = (eb: ExpressionBuilder<DB, 'billingSubscriptions'>) =>
  eb.not(
    eb.exists(
      eb
        .selectFrom('billingSubscriptions as newer')
        .select('newer.id')
        .whereRef('newer.billingCustomerId', '=', 'billingSubscriptions.billingCustomerId')
        .whereRef('newer.startedAt', '>', 'billingSubscriptions.startedAt'),
    ),
  );

const wasActive = (eb: ExpressionBuilder<DB, 'billingSubscriptions'>) =>
  eb.exists(
    eb
      .selectFrom('billingStatusChanges')
      .select('billingStatusChanges.id')
      .whereRef('billingStatusChanges.billingSubscriptionId', '=', 'billingSubscriptions.id')
      .where('billingStatusChanges.toStatus', '=', BillingStatus.Active),
  );

const inactiveSince = (eb: ExpressionBuilder<DB, 'billingSubscriptions'>) =>
  eb
    .selectFrom('billingStatusChanges')
    .select((change) => change.fn.max<Date>('billingStatusChanges.changedAt').as('changedAt'))
    .whereRef('billingStatusChanges.billingSubscriptionId', '=', 'billingSubscriptions.id')
    .where('billingStatusChanges.toStatus', '=', BillingStatus.Inactive)
    .as('inactiveSince');

@Injectable()
export class BillingDashboardRepository {
  constructor(@InjectKysely() private readonly db: Kysely<DB>) {}

  private subscriptions() {
    return this.db
      .selectFrom('billingSubscriptions')
      .innerJoin('billingCustomers', 'billingCustomers.id', 'billingSubscriptions.billingCustomerId')
      .leftJoin('users', 'users.id', 'billingCustomers.userId')
      .select([
        'billingSubscriptions.id as subscriptionId',
        'billingSubscriptions.provider',
        'billingSubscriptions.providerSubscriptionId',
        'billingSubscriptions.status',
        'billingSubscriptions.inactiveReason',
        'billingSubscriptions.route',
        'billingSubscriptions.currency',
        'billingSubscriptions.currentPeriodStart',
        'billingSubscriptions.currentPeriodEnd',
        'billingSubscriptions.cancelAt',
        'billingSubscriptions.endedAt',
        'billingSubscriptions.paymentFailedAt',
        'billingCustomers.userId',
        'users.email',
      ]);
  }

  async getSubscriptionCounts(endedSince: Date) {
    const row = await this.db
      .selectFrom('billingSubscriptions')
      .select((eb) => [
        eb.fn
          .countAll<string>()
          .filterWhere('endedAt', 'is', null)
          .filterWhere('status', '=', BillingStatus.New)
          .as('new'),
        eb.fn
          .countAll<string>()
          .filterWhere('endedAt', 'is', null)
          .filterWhere('status', '=', BillingStatus.Active)
          .as('active'),
        eb.fn
          .countAll<string>()
          .filterWhere('endedAt', 'is', null)
          .filterWhere('status', '=', BillingStatus.Active)
          .filterWhere('paymentFailedAt', 'is not', null)
          .as('pastDue'),
        eb.fn
          .countAll<string>()
          .filterWhere('endedAt', 'is', null)
          .filterWhere('status', '=', BillingStatus.Inactive)
          .as('inactive'),
        eb.fn
          .countAll<string>()
          .filterWhere('endedAt', 'is', null)
          .filterWhere('status', '=', BillingStatus.Inactive)
          .filterWhere('inactiveReason', '=', BillingInactiveReason.PaymentFailed)
          .as('paused'),
        eb.fn
          .countAll<string>()
          .filterWhere('endedAt', 'is', null)
          .filterWhere('cancelAt', 'is not', null)
          .as('cancelling'),
        eb.fn.countAll<string>().filterWhere('endedAt', '>=', endedSince).as('endedRecently'),
      ])
      .executeTakeFirstOrThrow();

    return {
      new: toCount(row.new),
      active: toCount(row.active),
      pastDue: toCount(row.pastDue),
      inactive: toCount(row.inactive),
      paused: toCount(row.paused),
      cancelling: toCount(row.cancelling),
      endedRecently: toCount(row.endedRecently),
    };
  }

  async countCustomers() {
    const row = await this.db
      .selectFrom('billingCustomers')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .executeTakeFirstOrThrow();

    return toCount(row.count);
  }

  async countEntitledUsers(now: Date) {
    const row = await this.db
      .selectFrom('users')
      .leftJoin('billingAccountMembers', 'billingAccountMembers.userId', 'users.id')
      .leftJoin('billingAccounts', 'billingAccounts.id', 'billingAccountMembers.billingAccountId')
      .innerJoin('users as payers', (join) =>
        join.onRef('payers.id', '=', sql<string>`coalesce("billingAccounts"."ownerId", "users"."id")`),
      )
      .innerJoin('billingEntitlements', (join) =>
        join.on((eb) =>
          eb.or([
            eb('billingEntitlements.userId', '=', eb.ref('payers.id')),
            eb('billingEntitlements.domain', '=', sql<string>`lower(split_part("payers"."email", '@', 2))`),
          ]),
        ),
      )
      .select((eb) => eb.fn.count<string>('users.id').distinct().as('count'))
      .where('billingEntitlements.revokedAt', 'is', null)
      .where((eb) => eb.or([eb('billingEntitlements.endsAt', 'is', null), eb('billingEntitlements.endsAt', '>', now)]))
      .executeTakeFirstOrThrow();

    return toCount(row.count);
  }

  async getCurrentPeriodUsage() {
    const rows = await this.db
      .selectFrom('billingSubscriptions')
      .innerJoin('billingUsageRecords', 'billingUsageRecords.billingSubscriptionId', 'billingSubscriptions.id')
      .select((eb) => [
        'billingSubscriptions.id as subscriptionId',
        'billingSubscriptions.currency',
        eb.fn.sum<string>('billingUsageRecords.megabyteMonths').as('megabyteMonths'),
        eb.fn.countAll<string>().as('days'),
        eb.fn.countAll<string>().filterWhere('billingUsageRecords.entitled', '=', true).as('entitledDays'),
        sql<string>`(array_agg("billingUsageRecords"."unitAmountDecimal" ORDER BY "billingUsageRecords"."day" DESC))[1]`.as(
          'unitAmountDecimal',
        ),
      ])
      .where('billingSubscriptions.endedAt', 'is', null)
      .where('billingSubscriptions.status', '!=', BillingStatus.New)
      .where(
        sql<boolean>`"billingUsageRecords"."day" + interval '12 hours' >= "billingSubscriptions"."currentPeriodStart"`,
      )
      .where(
        sql<boolean>`"billingUsageRecords"."day" + interval '12 hours' < "billingSubscriptions"."currentPeriodEnd"`,
      )
      .groupBy(['billingSubscriptions.id', 'billingSubscriptions.currency'])
      .execute();

    return rows.map((row) => ({
      subscriptionId: row.subscriptionId,
      currency: row.currency,
      unitAmountDecimal: row.unitAmountDecimal,
      megabyteMonths: toCount(row.megabyteMonths),
      days: toCount(row.days),
      entitledDays: toCount(row.entitledDays),
    }));
  }

  async getStatementTotals(since: Date) {
    const rows = await this.db
      .selectFrom('billingStatements')
      .select((eb) => [
        'currency',
        eb.fn.sum<string>('total').filterWhere('status', 'in', OUTSTANDING_STATUSES).as('outstanding'),
        eb.fn.countAll<string>().filterWhere('status', 'in', OUTSTANDING_STATUSES).as('outstandingCount'),
        eb.fn.sum<string>('total').filterWhere('status', '=', 'paid').filterWhere('paidAt', '>=', since).as('paid'),
      ])
      .groupBy('currency')
      .execute();

    return rows.map((row) => ({
      currency: row.currency,
      outstanding: toCount(row.outstanding),
      outstandingCount: toCount(row.outstandingCount),
      paid: toCount(row.paid),
    }));
  }

  async getOutstandingStatements(limit: number) {
    const rows = await this.db
      .selectFrom('billingStatements')
      .innerJoin('billingSubscriptions', 'billingSubscriptions.id', 'billingStatements.billingSubscriptionId')
      .innerJoin('billingCustomers', 'billingCustomers.id', 'billingSubscriptions.billingCustomerId')
      .leftJoin('users', 'users.id', 'billingCustomers.userId')
      .select([
        'billingStatements.providerInvoiceId',
        'billingStatements.status',
        'billingStatements.periodStart',
        'billingStatements.periodEnd',
        'billingStatements.total',
        'billingStatements.currency',
        'billingStatements.documentUrl',
        'billingSubscriptions.paymentFailedAt',
        'billingCustomers.userId',
        'users.email',
        matching,
      ])
      .where('billingStatements.status', 'in', OUTSTANDING_STATUSES)
      .orderBy('billingStatements.periodEnd')
      .limit(limit)
      .execute();

    return withTotal(rows.map(({ total, ...row }) => ({ ...row, amount: toCount(total) })));
  }

  async getPaymentFailures(limit: number) {
    const rows = await this.subscriptions()
      .select((eb) => [inactiveSince(eb), matching])
      .where('billingSubscriptions.endedAt', 'is', null)
      .where(isPaymentFailing)
      .orderBy('billingSubscriptions.paymentFailedAt', 'asc')
      .limit(limit)
      .execute();

    return withTotal(rows);
  }

  async getUnreportedUsageSummary(staleBefore: Date) {
    const row = await this.db
      .selectFrom('billingUsageRecords')
      .select((eb) => [
        eb.fn.countAll<string>().as('records'),
        eb.fn.countAll<string>().filterWhere('day', '<', staleBefore).as('stale'),
        eb.fn.countAll<string>().filterWhere('reportAttempts', '>', 0).as('failing'),
        eb.fn.min('day').as('oldestDay'),
      ])
      .where('reportedAt', 'is', null)
      .executeTakeFirstOrThrow();

    return {
      records: toCount(row.records),
      stale: toCount(row.stale),
      failing: toCount(row.failing),
      oldestDay: row.oldestDay ? new Date(row.oldestDay) : null,
    };
  }

  async getUnreportedUsage(staleBefore: Date, limit: number) {
    const rows = await this.subscriptions()
      .innerJoin('billingUsageRecords', 'billingUsageRecords.billingSubscriptionId', 'billingSubscriptions.id')
      .select((eb) => [
        eb.fn.countAll<string>().as('days'),
        eb.fn.min('billingUsageRecords.day').as('oldestDay'),
        eb.fn.max('billingUsageRecords.reportAttempts').as('reportAttempts'),
        sql<
          string | null
        >`(array_agg("billingUsageRecords"."lastReportError" ORDER BY "billingUsageRecords"."day" DESC) FILTER (WHERE "billingUsageRecords"."lastReportError" IS NOT NULL))[1]`.as(
          'lastReportError',
        ),
        matching,
      ])
      .where('billingUsageRecords.reportedAt', 'is', null)
      .groupBy(['billingSubscriptions.id', 'billingCustomers.id', 'users.id'])
      .having((eb) =>
        eb.or([
          eb(eb.fn.min('billingUsageRecords.day'), '<', staleBefore),
          eb(eb.fn.max('billingUsageRecords.reportAttempts'), '>', 0),
        ]),
      )
      .orderBy('oldestDay')
      .limit(limit)
      .execute();

    return withTotal(
      rows.map((row) => ({
        ...row,
        days: toCount(row.days),
        oldestDay: new Date(row.oldestDay),
        reportAttempts: toCount(row.reportAttempts),
      })),
    );
  }

  async getCarryCandidates(limit: number, offset: number) {
    return this.subscriptions()
      .where('billingSubscriptions.endedAt', 'is', null)
      .where('billingSubscriptions.status', '!=', BillingStatus.New)
      .where((eb) =>
        eb(
          eb
            .selectFrom('billingStatements')
            .select('billingStatements.total')
            .whereRef('billingStatements.billingSubscriptionId', '=', 'billingSubscriptions.id')
            .whereRef('billingStatements.periodEnd', '<=', 'billingSubscriptions.currentPeriodStart')
            .orderBy('billingStatements.periodStart', 'desc')
            .limit(1),
          '=',
          0,
        ),
      )
      .orderBy('billingSubscriptions.currentPeriodEnd')
      .orderBy('billingSubscriptions.id')
      .limit(limit)
      .offset(offset)
      .execute();
  }

  async getRenewals(from: Date, until: Date, limit: number) {
    const rows = await this.subscriptions()
      .select(matching)
      .where('billingSubscriptions.endedAt', 'is', null)
      .where('billingSubscriptions.status', '=', BillingStatus.Active)
      .where('billingSubscriptions.cancelAt', 'is', null)
      .where('billingSubscriptions.currentPeriodEnd', '>=', from)
      .where('billingSubscriptions.currentPeriodEnd', '<=', until)
      .orderBy('billingSubscriptions.currentPeriodEnd')
      .limit(limit)
      .execute();

    return withTotal(rows);
  }

  async getCancellations(endedSince: Date, limit: number) {
    const rows = await this.subscriptions()
      .select(matching)
      .where((eb) =>
        eb.or([
          eb.and([eb('billingSubscriptions.endedAt', 'is', null), eb('billingSubscriptions.cancelAt', 'is not', null)]),
          eb('billingSubscriptions.endedAt', '>=', endedSince),
        ]),
      )
      .orderBy(sql`coalesce("billingSubscriptions"."endedAt", "billingSubscriptions"."cancelAt")`, 'desc')
      .limit(limit)
      .execute();

    return withTotal(rows);
  }

  getStoppedSubscriptions(endedSince: Date) {
    return this.subscriptions()
      .select((eb) => [inactiveSince(eb)])
      .where(isLatestForCustomer)
      .where('users.id', 'is not', null)
      .where((eb) =>
        eb.or([
          eb.and([eb('billingSubscriptions.endedAt', '>=', endedSince), wasActive(eb)]),
          eb.and([
            eb('billingSubscriptions.endedAt', 'is', null),
            eb('billingSubscriptions.status', '=', BillingStatus.Inactive),
            eb('billingSubscriptions.inactiveReason', '=', BillingInactiveReason.PaymentFailed),
          ]),
        ]),
      )
      .execute();
  }

  async getFamilyPayers(userIds: string[]) {
    if (userIds.length === 0) {
      return new Map<string, string>();
    }

    const rows = await this.db
      .selectFrom('billingAccountMembers')
      .innerJoin('billingAccounts', 'billingAccounts.id', 'billingAccountMembers.billingAccountId')
      .select(['billingAccountMembers.userId', 'billingAccounts.ownerId'])
      .where('billingAccountMembers.userId', 'in', userIds)
      .whereRef('billingAccounts.ownerId', '!=', 'billingAccountMembers.userId')
      .execute();

    return new Map(rows.map(({ userId, ownerId }) => [userId, ownerId]));
  }

  async getLatestSubscriptions(userIds: string[]) {
    if (userIds.length === 0) {
      return new Map<string, BillingSubscription>();
    }

    const rows = await this.db
      .selectFrom('billingSubscriptions')
      .innerJoin('billingCustomers', 'billingCustomers.id', 'billingSubscriptions.billingCustomerId')
      .distinctOn('billingCustomers.userId')
      .selectAll('billingSubscriptions')
      .select('billingCustomers.userId')
      .where('billingCustomers.userId', 'in', userIds)
      .orderBy('billingCustomers.userId')
      .orderBy(sql`"billingSubscriptions"."endedAt" IS NULL`, 'desc')
      .orderBy('billingSubscriptions.startedAt', 'desc')
      .execute();

    return new Map(rows.flatMap(({ userId, ...subscription }) => (userId ? [[userId, subscription] as const] : [])));
  }

  async getLatestNotices(userIds: string[]) {
    if (userIds.length === 0) {
      return new Map<string, { kind: BillingNoticeKind; createdAt: Date }>();
    }

    const rows = await this.db
      .selectFrom('billingNotices')
      .distinctOn('userId')
      .select(['userId', 'kind', 'createdAt'])
      .where('userId', 'in', userIds)
      .orderBy('userId')
      .orderBy('createdAt', 'desc')
      .execute();

    return new Map(rows.map(({ userId, kind, createdAt }) => [userId, { kind, createdAt }]));
  }

  async getNoticeCounts(since: Date) {
    const rows = await this.db
      .selectFrom('billingNotices')
      .select((eb) => ['kind', eb.fn.countAll<string>().as('count')])
      .where('createdAt', '>=', since)
      .groupBy('kind')
      .execute();

    return rows.map(({ kind, count }) => ({ kind, count: toCount(count) }));
  }

  async getRecentNotices(limit: number) {
    const rows = await this.db
      .selectFrom('billingNotices')
      .innerJoin('users', 'users.id', 'billingNotices.userId')
      .select([
        'billingNotices.id',
        'billingNotices.kind',
        'billingNotices.createdAt',
        'billingNotices.userId',
        'users.email',
        matching,
      ])
      .orderBy('billingNotices.createdAt', 'desc')
      .limit(limit)
      .execute();

    return withTotal(rows);
  }
}
