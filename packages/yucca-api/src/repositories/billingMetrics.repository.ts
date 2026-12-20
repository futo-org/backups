import { Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { countEntitledUsers } from 'src/repositories/billingEntitlement.repository.js';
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

  countEntitledUsers(now: Date) {
    return countEntitledUsers(this.db, now);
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

  async storageCredits(now: Date) {
    // Aggregate each lot before joining it to its offer so multiple debits never multiply issuance.
    const { rows } = await sql<{ id: string; issued: string; spent: string; available: string }>`
      with sources as (
        select id::text from "storageOffers" where "isCredit"
        union all values ('direct')
      ), spent as (
        select "creditId",sum("megabyteMonths") as amount from "storageCreditDebits" group by "creditId"
      ), lots as (
        select case when c.source = 'staff' then 'direct' else cl."offerId"::text end as bucket,
               c."megabyteMonths" as issued,coalesce(s.amount,0) as spent,
               case when c."revokedAt" is null and (c."endsAt" is null or c."endsAt" > ${now})
                    then c."megabyteMonths" - coalesce(s.amount,0) else 0 end as available
        from "storageCredits" c
        left join "storageOfferClaims" cl on cl."creditId" = c.id
        left join spent s on s."creditId" = c.id
        where c.source in ('staff','offer') and c."createdAt" <= ${now}
      )
      select sources.id, coalesce(sum(issued),0) as issued, coalesce(sum(spent),0) as spent,
             coalesce(sum(available),0) as available
      from sources left join lots on lots.bucket=sources.id group by sources.id
    `.execute(this.db);
    return rows.map(({ id, issued, spent, available }) => ({
      id,
      issued: Number(issued),
      spent: Number(spent),
      available: Number(available),
    }));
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
