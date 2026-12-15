import { Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { UserBillingResponseDto } from 'src/dto/admin/billing.dto.js';
import { DB } from 'src/schema/index.js';

@Injectable()
export class BillingRepository {
  constructor(@InjectKysely() private readonly db: Kysely<DB>) {}

  async getByUser(userId: string): Promise<UserBillingResponseDto> {
    const customer = await this.db
      .selectFrom('billingCustomers')
      .select(['id', 'provider', 'providerCustomerId'])
      .where('userId', '=', userId)
      .executeTakeFirst();

    if (!customer) {
      return { billing: null };
    }

    const subscription = await this.db
      .selectFrom('billingSubscriptions')
      .select(['id', 'status', 'route', 'currentPeriodEnd', 'cancelAt', 'endedAt'])
      .where('billingCustomerId', '=', customer.id)
      .orderBy(sql`"endedAt" IS NULL`, 'desc')
      .orderBy('startedAt', 'desc')
      .executeTakeFirst();
    const [usage, statements, statusChanges, providerEvents] = await Promise.all([
      subscription
        ? this.db
            .selectFrom('billingUsageRecords')
            .select(['day', 'megabyteMonths', 'reportedAt', 'reportAttempts', 'lastReportError'])
            .where('billingSubscriptionId', '=', subscription.id)
            .orderBy('day', 'desc')
            .limit(30)
            .execute()
        : [],
      this.db
        .selectFrom('billingStatements')
        .innerJoin('billingSubscriptions', 'billingSubscriptions.id', 'billingStatements.billingSubscriptionId')
        .select(['providerInvoiceId', 'billingStatements.status', 'total', 'billingStatements.currency', 'periodEnd'])
        .where('billingSubscriptions.billingCustomerId', '=', customer.id)
        .orderBy('periodEnd', 'desc')
        .limit(12)
        .execute(),
      this.db
        .selectFrom('billingStatusChanges')
        .innerJoin('billingSubscriptions', 'billingSubscriptions.id', 'billingStatusChanges.billingSubscriptionId')
        .select(['billingStatusChanges.id', 'toStatus', 'reason', 'changedAt'])
        .where('billingSubscriptions.billingCustomerId', '=', customer.id)
        .orderBy('changedAt', 'desc')
        .limit(20)
        .execute(),
      this.db
        .selectFrom('billingProviderEvents')
        .innerJoin('billingSubscriptions', 'billingSubscriptions.id', 'billingProviderEvents.billingSubscriptionId')
        .select(['providerEventId', 'type', 'occurredAt'])
        .where('billingSubscriptions.billingCustomerId', '=', customer.id)
        .orderBy('occurredAt', 'desc')
        .limit(20)
        .execute(),
    ]);

    return {
      billing: {
        provider: customer.provider,
        providerCustomerId: customer.providerCustomerId,
        subscription: subscription
          ? {
              status: subscription.status,
              route: subscription.route,
              currentPeriodEnd: subscription.currentPeriodEnd,
              cancelAt: subscription.cancelAt,
              endedAt: subscription.endedAt,
            }
          : null,
        usage: usage.map((row) => ({ ...row, megabyteMonths: Number(row.megabyteMonths) })),
        statements: statements.map((row) => ({ ...row, total: Number(row.total) })),
        statusChanges,
        providerEvents,
      },
    };
  }
}
