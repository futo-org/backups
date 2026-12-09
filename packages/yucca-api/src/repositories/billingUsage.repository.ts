import { Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from 'src/schema/index.js';
import { UsageRecord } from 'src/types/billing.js';
import { startOfUtcDay, toUsageRecord } from 'src/utils/usageMath.js';

@Injectable()
export class BillingUsageRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  getUsageRecords(billingSubscriptionId: string, fromDay: string, untilDay: string): Promise<UsageRecord[]> {
    return this.db
      .selectFrom('billingUsageRecords')
      .selectAll()
      .where('billingSubscriptionId', '=', billingSubscriptionId)
      .where('day', '>=', startOfUtcDay(fromDay))
      .where('day', '<', startOfUtcDay(untilDay))
      .orderBy('day')
      .execute()
      .then((records) => records.map((record) => toUsageRecord(record)));
  }
}
