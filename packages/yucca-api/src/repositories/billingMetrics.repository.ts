import { Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { BillingStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';

@Injectable()
export class BillingMetricsRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  async countOpenSubscriptionsByState() {
    const rows = await this.db
      .selectFrom('billingSubscriptions')
      .select(['status', 'inactiveReason'])
      .select((eb) => [
        eb('paymentFailedAt', 'is not', null).as('pastDue'),
        eb('cancelAt', 'is not', null).as('cancelling'),
        eb.fn.countAll<string>().as('count'),
      ])
      .where('endedAt', 'is', null)
      .groupBy(['status', 'inactiveReason', 'pastDue', 'cancelling'])
      .execute();

    return rows.map((row) => ({
      ...row,
      pastDue: Boolean(row.pastDue),
      cancelling: Boolean(row.cancelling),
      count: Number(row.count),
    }));
  }

  async countEndedSubscriptions(since: Date) {
    const rows = await this.db
      .selectFrom('billingSubscriptions')
      .select(['inactiveReason', (eb) => eb.fn.countAll<string>().as('count')])
      .where('endedAt', '>=', since)
      .groupBy('inactiveReason')
      .execute();

    return rows.map(({ inactiveReason, count }) => ({ inactiveReason, count: Number(count) }));
  }

  async countUpcoming(now: Date, until: Date) {
    const row = await this.db
      .selectFrom('billingSubscriptions')
      .select((eb) => [
        eb.fn
          .countAll<string>()
          .filterWhere((inner) =>
            inner.and([
              inner('status', '=', BillingStatus.Active),
              inner('cancelAt', 'is', null),
              inner('currentPeriodEnd', '>', now),
              inner('currentPeriodEnd', '<=', until),
            ]),
          )
          .as('renewals'),
        eb.fn
          .countAll<string>()
          .filterWhere((inner) => inner.and([inner('cancelAt', '>', now), inner('cancelAt', '<=', until)]))
          .as('cancellations'),
      ])
      .where('endedAt', 'is', null)
      .executeTakeFirstOrThrow();

    return { renewals: Number(row.renewals), cancellations: Number(row.cancellations) };
  }

  async countCustomers() {
    const { count } = await this.db
      .selectFrom('billingCustomers')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .executeTakeFirstOrThrow();

    return Number(count);
  }

  async countEntitledUsers(now: Date) {
    const { count } = await this.db
      .selectFrom('users')
      .innerJoin('billingEntitlements', (join) =>
        join.on((eb) =>
          eb.or([
            eb('billingEntitlements.userId', '=', eb.ref('users.id')),
            eb('billingEntitlements.domain', '=', sql<string>`lower(split_part("users"."email", '@', 2))`),
          ]),
        ),
      )
      .select((eb) => eb.fn.count<string>('users.id').distinct().as('count'))
      .where('billingEntitlements.createdAt', '<=', now)
      .where('billingEntitlements.revokedAt', 'is', null)
      .where((eb) => eb.or([eb('billingEntitlements.endsAt', 'is', null), eb('billingEntitlements.endsAt', '>', now)]))
      .executeTakeFirstOrThrow();

    return Number(count);
  }

  async sumOutstandingStatements() {
    const rows = await this.db
      .selectFrom('billingStatements')
      .select(['currency', 'status'])
      .select((eb) => [eb.fn.countAll<string>().as('count'), eb.fn.sum<string>('total').as('total')])
      .where('status', 'in', ['open', 'uncollectible'])
      .groupBy(['currency', 'status'])
      .execute();

    return rows.map(({ currency, status, count, total }) => ({
      currency,
      status,
      count: Number(count),
      total: Number(total),
    }));
  }

  async sumRecentStatements(from: Date, until: Date) {
    const rows = await this.db
      .selectFrom('billingStatements')
      .select(['currency', 'status', (eb) => eb.fn.sum<string>('total').as('total')])
      .where((eb) =>
        eb.or([
          eb.and([eb('status', '=', 'paid'), eb('paidAt', '>=', from), eb('paidAt', '<=', until)]),
          eb.and([eb('status', '!=', 'paid'), eb('periodEnd', '>=', from), eb('periodEnd', '<=', until)]),
        ]),
      )
      .groupBy(['currency', 'status'])
      .execute();

    return rows.map(({ currency, status, total }) => ({ currency, status, total: Number(total) }));
  }

  async getUsageReportingHealth() {
    const row = await this.db
      .selectFrom('billingUsageRecords')
      .select((eb) => [
        eb.fn.countAll<string>().as('unreported'),
        eb.fn.countAll<string>().filterWhere('lastReportError', 'is not', null).as('failing'),
        eb.fn.min('createdAt').as('oldestCreatedAt'),
      ])
      .where('reportedAt', 'is', null)
      .executeTakeFirstOrThrow();

    return {
      unreported: Number(row.unreported),
      failing: Number(row.failing),
      oldestCreatedAt: row.oldestCreatedAt ? new Date(row.oldestCreatedAt) : null,
    };
  }

  async countNoticesByKind(since: Date) {
    const rows = await this.db
      .selectFrom('billingNotices')
      .select(['kind', (eb) => eb.fn.countAll<string>().as('count')])
      .where('createdAt', '>=', since)
      .groupBy('kind')
      .execute();

    return rows.map(({ kind, count }) => ({ kind, count: Number(count) }));
  }

  getOpenSubscriptions() {
    return this.db
      .selectFrom('billingSubscriptions')
      .select(['id', 'currency', 'currentPeriodStart', 'currentPeriodEnd'])
      .where('endedAt', 'is', null)
      .execute();
  }
}
