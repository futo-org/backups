import { MS_PER_DAY } from '@common/server';
import { ConflictException, Injectable } from '@nestjs/common';
import { type Insertable, Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { MB } from 'src/constants.js';
import { env } from 'src/env.js';
import { DB } from 'src/schema/index.js';
import { BillingUsageRecordTable } from 'src/schema/tables/billingUsageRecord.table.js';
import { StorageCreditTable } from 'src/schema/tables/storageCredit.table.js';
import {
  CREDIT_MINIMUM,
  CreditPeriod,
  measureCreditUsage,
  newCreditPeriod,
  periodDays,
  remainingCoverage,
} from 'src/utils/storageCredit.js';
import { startOfUtcDay, toUtcDay } from 'src/utils/usageMath.js';

type Issue = Insertable<StorageCreditTable>;
type Meter = { userId: string; day: Date; userIds: string[]; excessBytes: number; baseApplies: boolean };
type SubscriptionMeter = { period: CreditPeriod; record: Insertable<BillingUsageRecordTable> };

export async function issueCredit(db: Kysely<DB>, credit: Issue) {
  const inserted = await db
    .insertInto('storageCredits')
    .values(credit)
    .onConflict((oc) => oc.columns(['source', 'reference']).doNothing())
    .returningAll()
    .executeTakeFirst();
  if (inserted) {
    return { credit: inserted, created: true };
  }
  const existing = await db
    .selectFrom('storageCredits')
    .selectAll()
    .where('source', '=', credit.source)
    .where('reference', '=', credit.reference)
    .executeTakeFirstOrThrow();
  if (
    existing.userId !== credit.userId ||
    Number(existing.megabyteMonths) !== credit.megabyteMonths ||
    existing.endsAt?.getTime() !== credit.endsAt?.getTime() ||
    existing.reason !== credit.reason ||
    existing.createdBy !== credit.createdBy
  ) {
    throw new ConflictException('This request already issued different credits. Reload the balance.');
  }
  return { credit: existing, created: false };
}

const lotsFor = (db: Kysely<DB>, userId: string) =>
  db
    .selectFrom('storageCredits as lot')
    .selectAll('lot')
    .select((eb) =>
      eb
        .selectFrom('storageCreditDebits as spend')
        .select(({ fn }) => fn.sum<string>('spend.megabyteMonths').as('spent'))
        .whereRef('spend.creditId', '=', 'lot.id')
        .as('spent'),
    )
    .where('lot.userId', '=', userId)
    .orderBy('lot.endsAt', (o) => o.asc().nullsLast())
    .orderBy(sql`(lot.source = 'purchase')`)
    .orderBy('lot.createdAt')
    .orderBy('lot.id');

const latestDay = (db: Kysely<DB>, userId: string, until: Date) =>
  db
    .selectFrom('storageCreditDays')
    .selectAll()
    .where('userId', '=', userId)
    .where('day', '<', until)
    .orderBy('day', 'desc')
    .limit(1)
    .executeTakeFirst();

@Injectable()
export class StorageCreditRepository {
  constructor(@InjectKysely() private readonly db: Kysely<DB>) {}

  issue(credit: Issue) {
    return issueCredit(this.db, credit);
  }

  revoke(userId: string, id: string, staff: string) {
    return this.db
      .updateTable('storageCredits')
      .set({ revokedAt: new Date(), revokedBy: staff })
      .where('userId', '=', userId)
      .where('id', '=', id)
      .where('revokedAt', 'is', null)
      .where('source', '!=', 'purchase')
      .returning('id')
      .executeTakeFirst();
  }

  async balances(userId: string, now: Date, currentBytes?: () => Promise<number>) {
    const lots = await lotsFor(this.db, userId).execute();
    if (lots.length === 0) {
      return;
    }
    const day = await latestDay(this.db, userId, new Date(startOfUtcDay(toUtcDay(now)).getTime() + MS_PER_DAY));
    const history = lots.map((lot) => {
      const amount = Number(lot.megabyteMonths);
      const spent = Number(lot.spent ?? 0);
      const available = lot.createdAt > now || lot.revokedAt || (lot.endsAt && lot.endsAt <= now) ? 0 : amount - spent;
      return {
        id: lot.id,
        source: lot.source,
        createdAt: lot.createdAt,
        endsAt: lot.endsAt,
        revokedAt: lot.revokedAt,
        amount,
        spent,
        available,
      };
    });
    const available = history.reduce((total, lot) => total + lot.available, 0);
    const active = day && !day.usageRecordId && day.periodEnd > now && Number(day.funded) > 0 ? day : undefined;
    const covered = active ? remainingCoverage({ ...active, funded: Number(active.funded) }) : 0;
    let access = active ? covered + available > 0 : available >= CREDIT_MINIMUM;
    if (access && currentBytes) {
      // Reserve enough for the current rate since the last complete reading. Only the worker posts debits.
      const today = startOfUtcDay(toUtcDay(now));
      const period = active ?? newCreditPeriod(today);
      const pending = active ? Math.max(0, (today.getTime() - active.day.getTime()) / MS_PER_DAY) : 1;
      const bytes = await currentBytes();
      const pendingUsage = Math.round(((bytes / MB) * pending) / periodDays(period));
      access = pendingUsage <= covered + available;
    }
    return {
      available,
      covered,
      periodEnd: active?.periodEnd ?? null,
      minimum: CREDIT_MINIMUM,
      access,
      history,
    };
  }

  async payers() {
    const rows = await this.db
      .selectFrom('storageCredits as c')
      .select('c.userId')
      .select((eb) => [
        eb.fn.min('c.createdAt').as('first'),
        eb
          .selectFrom('storageCreditDays as d')
          .select(({ fn }) => fn.max('d.day').as('latest'))
          .whereRef('d.userId', '=', 'c.userId')
          .as('latest'),
      ])
      .groupBy('c.userId')
      .execute();
    return new Map(rows.map((row) => [row.userId, { first: row.first, latest: row.latest }]));
  }

  async record(meter: Meter, subscription?: SubscriptionMeter) {
    const { userId, day, userIds, excessBytes, baseApplies } = meter;
    const end = new Date(day.getTime() + MS_PER_DAY);
    await this.db.transaction().execute(async (db) => {
      await db.selectFrom('users').select('id').where('id', '=', userId).forUpdate().executeTakeFirstOrThrow();
      if (
        await db
          .selectFrom('storageCreditDays')
          .select('id')
          .where('userId', '=', userId)
          .where('day', '=', day)
          .executeTakeFirst()
      ) {
        return;
      }
      const previous = await latestDay(db, userId, day);
      const continuing = previous && previous.periodEnd > day;
      const period =
        subscription?.period ??
        (continuing && !previous.usageRecordId
          ? previous
          : newCreditPeriod(
              day,
              previous && Number(previous.funded) > 0 && previous.periodEnd.getTime() === day.getTime()
                ? previous.anchorDay
                : undefined,
            ));
      const minimum = subscription ? env.BILLING_MINIMUM_MEGABYTE_MONTHS : CREDIT_MINIMUM;
      let prior =
        continuing &&
        !!previous.usageRecordId === !!subscription &&
        previous.periodStart.getTime() === period.periodStart.getTime()
          ? { byteDays: previous.byteDays, required: Number(previous.required), funded: Number(previous.funded) }
          : undefined;
      let usageRecordId: string | null = null;
      if (subscription) {
        const row = await db
          .insertInto('billingUsageRecords')
          .values(subscription.record)
          .onConflict((oc) => oc.columns(['billingSubscriptionId', 'day']).doNothing())
          .returning('id')
          .executeTakeFirst();
        if (!row) {
          return;
        }
        usageRecordId = row.id;
        if (!prior) {
          const before = await db
            .selectFrom('billingUsageRecords')
            .select((eb) => eb.fn.sum<string>('megabyteMonths').as('used'))
            .where('billingSubscriptionId', '=', subscription.record.billingSubscriptionId)
            .where('day', '>=', period.periodStart)
            .where('day', '<', day)
            .executeTakeFirstOrThrow();
          const used = Number(before.used ?? 0);
          const carried =
            continuing && !previous.usageRecordId
              ? remainingCoverage({ ...previous, funded: Number(previous.funded) })
              : 0;
          prior = {
            byteDays: (BigInt(used) * BigInt(periodDays(period) * MB)).toString(),
            required: used ? Math.max(used, minimum) : 0,
            funded: carried,
          };
        }
      }
      const lots = await lotsFor(db, userId)
        .where('lot.createdAt', '<', end)
        .where((eb) => eb.or([eb('lot.revokedAt', 'is', null), eb('lot.revokedAt', '>', day)]))
        .where((eb) => eb.or([eb('lot.endsAt', 'is', null), eb('lot.endsAt', '>', day)]))
        .forUpdate()
        .execute();
      const available = lots.reduce((sum, lot) => sum + Number(lot.megabyteMonths) - Number(lot.spent ?? 0), 0);
      const { debit, ...state } = measureCreditUsage(
        period,
        prior,
        excessBytes,
        baseApplies,
        available,
        !!subscription,
        minimum,
      );
      // Keep the invoice calculation with the usage record even after account deletion removes the wallet.
      if (usageRecordId && state.funded) {
        await db
          .updateTable('billingUsageRecords')
          .set({ creditFunded: state.funded, creditRequired: state.required })
          .where('id', '=', usageRecordId)
          .execute();
      }
      const { periodStart, periodEnd, anchorDay } = period;
      const { id } = await db
        .insertInto('storageCreditDays')
        .values({
          userId,
          day,
          userIds,
          usageRecordId,
          periodStart,
          periodEnd: !subscription && !state.funded ? end : periodEnd,
          anchorDay,
          ...state,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      let remaining = debit;
      for (const lot of lots) {
        if (!remaining) {
          break;
        }
        const amount = Math.min(remaining, Number(lot.megabyteMonths) - Number(lot.spent ?? 0));
        if (amount > 0) {
          await db
            .insertInto('storageCreditDebits')
            .values({ creditId: lot.id, dayId: id, megabyteMonths: amount })
            .execute();
          remaining -= amount;
        }
      }
    });
  }
}
