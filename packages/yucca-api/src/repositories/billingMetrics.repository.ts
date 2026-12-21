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

  async freeStorage(now: Date, includedBytes: number) {
    const { rows } = await sql<{
      source: 'offer' | 'direct' | 'domain';
      id: string;
      name: string;
      claims: string;
      payers: string;
      granted: string;
      covered: string;
      stored: string;
    }>`
      with usage as (
        select coalesce(a."ownerId", u.id) as payer,
               coalesce(sum(m."billableBytes"), 0) as billable, coalesce(sum(m."sizeBytes"), 0) as stored
        from users u
        left join "billingAccountMembers" f on f."userId" = u.id
        left join "billingAccounts" a on a.id = f."billingAccountId"
        left join connections c on c."userId" = u.id
        left join "connectionMetrics" m on m."connectionId" = c.id
        group by 1
      ), eligible as (
        select usage.*, e.id, e."keepMinimum", e."endsAt", e."createdAt",
               e."freeGigabytes"::bigint * 1000000000 as quota,
               coalesce(cl."offerId"::text, case when e.domain is null then 'direct' else 'domain' end) as bucket
        from usage
        join users u on u.id = usage.payer
        join "billingEntitlements" e on e."userId" = u.id or e.domain = lower(split_part(u.email, '@', 2))
        left join "storageOfferClaims" cl on cl."entitlementId" = e.id
        where e."createdAt" <= ${now} and e."revokedAt" is null and (e."endsAt" is null or e."endsAt" > ${now})
          and (not e."requiresSubscription" or exists (
            select 1 from "billingCustomers" c join "billingSubscriptions" s on s."billingCustomerId" = c.id
            where c."userId" = u.id and s.status = ${BillingStatus.Active} and s."endedAt" is null
          ))
      ), effective as (
        select distinct on (payer) *
        from eligible
        order by payer, (not "keepMinimum" and (quota is null or quota >= billable)) desc,
                 quota desc nulls first, "keepMinimum", "endsAt" desc nulls first, "createdAt", id
      ), sources as (
        select 'offer' as source, o.id::text, o.name, count(cl.id) as claims
        from "storageOffers" o left join "storageOfferClaims" cl on cl."offerId" = o.id
        group by o.id
        union all values ('direct', 'direct', 'Direct grants', 0), ('domain', 'domain', 'Email domains', 0)
      )
      select s.*, count(e.payer) as payers, coalesce(sum(e.stored), 0) as stored,
             coalesce(sum(e.quota), 0) as granted,
             coalesce(sum(least(e.quota, greatest(0, e.billable - case when e."keepMinimum" then ${includedBytes}::bigint else 0 end))), 0) as covered
      from sources s left join effective e on e.bucket = s.id
      group by s.source, s.id, s.name, s.claims
    `.execute(this.db);

    return rows.map(({ source, id, name, claims, payers, granted, covered, stored }) => ({
      source,
      id,
      name,
      claims: Number(claims),
      payers: Number(payers),
      granted: Number(granted),
      covered: Number(covered),
      stored: Number(stored),
    }));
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
