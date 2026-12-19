import { Injectable } from '@nestjs/common';
import { Insertable, Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from 'src/schema/index.js';
import { BillingUsageRecordTable } from 'src/schema/tables/billingUsageRecord.table.js';
import { BillingSubscriptionToRecord, RepositoryReading, UnreportedUsage, UsageRecord } from 'src/types/billing.js';
import { firstUsageDayFrom, startOfUtcDay, toUsageRecord, toUtcDay } from 'src/utils/usageMath.js';

@Injectable()
export class BillingUsageRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  createUsageRecord({ day, ...record }: Omit<Insertable<BillingUsageRecordTable>, 'day'> & { day: string }) {
    return this.db
      .insertInto('billingUsageRecords')
      .values({ ...record, day: startOfUtcDay(day) })
      .onConflict((oc) => oc.columns(['billingSubscriptionId', 'day']).doNothing())
      .execute();
  }

  async getSubscriptionsToRecord(endedSince: Date): Promise<BillingSubscriptionToRecord[]> {
    const rows = await this.db
      .selectFrom('billingSubscriptions')
      .innerJoin('billingCustomers', 'billingCustomers.id', 'billingSubscriptions.billingCustomerId')
      .selectAll('billingSubscriptions')
      .select(['billingCustomers.userId', 'billingCustomers.providerCustomerId'])
      .select((eb) =>
        eb
          .selectFrom('billingUsageRecords')
          .select(({ fn }) => fn.max('billingUsageRecords.day').as('day'))
          .whereRef('billingUsageRecords.billingSubscriptionId', '=', 'billingSubscriptions.id')
          .as('lastRecordedDay'),
      )
      .where((eb) =>
        eb.or([eb('billingSubscriptions.endedAt', 'is', null), eb('billingSubscriptions.endedAt', '>=', endedSince)]),
      )
      .orderBy('billingSubscriptions.startedAt')
      .orderBy('billingSubscriptions.id')
      .execute();

    return rows.map((row) => ({
      ...row,
      lastRecordedDay: row.lastRecordedDay ? toUtcDay(new Date(row.lastRecordedDay)) : null,
    }));
  }

  async getPreviousSubscriptionEnd(userId: string, before: Date) {
    const row = await this.db
      .selectFrom('billingSubscriptions')
      .innerJoin('billingCustomers', 'billingCustomers.id', 'billingSubscriptions.billingCustomerId')
      .select(({ fn }) => fn.max('billingSubscriptions.endedAt').as('endedAt'))
      .where('billingCustomers.userId', '=', userId)
      .where('billingSubscriptions.endedAt', '<=', before)
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom('billingUsageRecords')
            .select('billingUsageRecords.id')
            .whereRef('billingUsageRecords.billingSubscriptionId', '=', 'billingSubscriptions.id'),
        ),
      )
      .executeTakeFirst();

    return row?.endedAt ? new Date(row.endedAt) : null;
  }

  getFamilyStays(ownerId: string, from: Date) {
    return this.db
      .selectFrom('billingAccountMemberHistory')
      .select(['userId', 'ownerId', 'joinedAt', 'leftAt'])
      .where((eb) =>
        eb.or([
          eb('userId', '=', ownerId),
          eb(
            'userId',
            'in',
            eb
              .selectFrom('billingAccountMemberHistory as stay')
              .select('stay.userId')
              .where('stay.ownerId', '=', ownerId)
              .where((stay) => stay.or([stay('stay.leftAt', 'is', null), stay('stay.leftAt', '>', from)])),
          ),
        ]),
      )
      .where((eb) => eb.or([eb('leftAt', 'is', null), eb('leftAt', '>', from)]))
      .orderBy('joinedAt')
      .execute();
  }

  async getBilledUserIds(day: string) {
    const rows = await this.db
      .selectFrom('billingUsageRecords')
      .select('userIds')
      .where('day', '=', startOfUtcDay(day))
      .execute();

    return new Set(rows.flatMap(({ userIds }) => userIds));
  }

  async getStorageClusterCodes(userIds: string[]) {
    const rows = await this.db
      .selectFrom('repositories')
      .select('storageClusterCode')
      .distinct()
      .where('userId', 'in', userIds)
      .execute();

    return rows.map(({ storageClusterCode }) => storageClusterCode);
  }

  async getLatestMeterReadings() {
    const rows = await this.db
      .selectFrom('repositoryMeter')
      .select(({ fn }) => ['storageClusterCode', fn.max('timestamp').as('timestamp')])
      .groupBy('storageClusterCode')
      .execute();

    return new Map(rows.map(({ storageClusterCode, timestamp }) => [storageClusterCode, new Date(timestamp)]));
  }

  async getRepositoryReadings(
    userIds: string[],
    from: Date,
    until: Date,
    earliestBaselineAt: Date,
  ): Promise<{ opening: RepositoryReading[]; during: RepositoryReading[] }> {
    const readings = this.db
      .selectFrom('repositoryMeterHistory')
      .select([
        'repositoryMeterHistory.repositoryId',
        'repositoryMeterHistory.connectionId',
        'repositoryMeterHistory.connectionType',
        'repositoryMeterHistory.sizeBytes',
        'repositoryMeterHistory.objectCount',
        'repositoryMeterHistory.timestamp',
      ])
      .where('repositoryMeterHistory.userId', 'in', userIds);
    const [opening, during] = await Promise.all([
      readings
        .distinctOn('repositoryMeterHistory.repositoryId')
        .where('repositoryMeterHistory.timestamp', '>=', earliestBaselineAt)
        .where('repositoryMeterHistory.timestamp', '<', from)
        .orderBy('repositoryMeterHistory.repositoryId')
        .orderBy('repositoryMeterHistory.timestamp', 'desc')
        .execute(),
      readings
        .where('repositoryMeterHistory.timestamp', '>=', from)
        .where('repositoryMeterHistory.timestamp', '<', until)
        .orderBy('repositoryMeterHistory.timestamp')
        .execute(),
    ]);

    const toReading = (row: (typeof during)[number]): RepositoryReading => ({
      ...row,
      sizeBytes: Number(row.sizeBytes),
      objectCount: Number(row.objectCount),
      timestamp: new Date(row.timestamp),
    });

    return {
      opening: opening.map((row) => toReading({ ...row, timestamp: from })),
      during: during.map((row) => toReading(row)),
    };
  }

  async getUsageRecords(billingSubscriptionId: string, fromDay: string, untilDay: string): Promise<UsageRecord[]> {
    const subscription = await this.db
      .selectFrom('billingSubscriptions')
      .select('startedAt')
      .where('id', '=', billingSubscriptionId)
      .executeTakeFirst();
    const includesDaysBeforeStart = subscription !== undefined && fromDay <= firstUsageDayFrom(subscription.startedAt);

    return this.db
      .selectFrom('billingUsageRecords')
      .selectAll()
      .where('billingSubscriptionId', '=', billingSubscriptionId)
      .$if(!includesDaysBeforeStart, (qb) => qb.where('day', '>=', startOfUtcDay(fromDay)))
      .where('day', '<', startOfUtcDay(untilDay))
      .orderBy('day')
      .execute()
      .then((records) => records.map((record) => toUsageRecord(record)));
  }

  getUnreportedUsage(): Promise<UnreportedUsage[]> {
    return this.db
      .selectFrom('billingUsageRecords')
      .innerJoin('billingSubscriptions', 'billingSubscriptions.id', 'billingUsageRecords.billingSubscriptionId')
      .innerJoin('billingCustomers', 'billingCustomers.id', 'billingSubscriptions.billingCustomerId')
      .selectAll('billingUsageRecords')
      .select([
        'billingCustomers.providerCustomerId',
        'billingSubscriptions.startedAt',
        'billingSubscriptions.currentPeriodStart',
        'billingSubscriptions.currentPeriodEnd',
        'billingSubscriptions.cancelAt',
        'billingSubscriptions.endedAt',
      ])
      .where('billingUsageRecords.reportedAt', 'is', null)
      .orderBy('billingUsageRecords.day')
      .execute()
      .then((records) => records.map((record) => toUsageRecord(record)));
  }

  markUsageReported(ids: string[], reportedAt: Date) {
    return this.db
      .updateTable('billingUsageRecords')
      .set((eb) => ({ reportedAt, lastReportError: null, reportAttempts: eb('reportAttempts', '+', 1) }))
      .where('id', 'in', ids)
      .execute();
  }

  markUsageReportFailed(id: string, error: string) {
    return this.db
      .updateTable('billingUsageRecords')
      .set((eb) => ({ lastReportError: error, reportAttempts: eb('reportAttempts', '+', 1) }))
      .where('id', '=', id)
      .execute();
  }
}
