import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { inTransaction } from 'src/repositories/transaction.js';
import { BillingProviderName } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { BillingProviderEventTable } from 'src/schema/tables/billingProviderEvent.table.js';
import { BillingStatementTable } from 'src/schema/tables/billingStatement.table.js';
import { BillingStatusChangeTable } from 'src/schema/tables/billingStatusChange.table.js';
import { BillingSubscriptionTable } from 'src/schema/tables/billingSubscription.table.js';
import { BillingSubscriptionState } from 'src/types/billing.js';

@Injectable()
export class BillingSubscriptionRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  withTransaction<T>(operation: (subscriptions: BillingSubscriptionRepository) => Promise<T>) {
    return inTransaction(this.db, (transaction) => operation(new BillingSubscriptionRepository(transaction)));
  }

  createProviderEvent(event: Insertable<BillingProviderEventTable>) {
    return this.db
      .insertInto('billingProviderEvents')
      .values(event)
      .onConflict((oc) => oc.columns(['provider', 'providerEventId']).doNothing())
      .execute();
  }

  createSubscription(subscription: Insertable<BillingSubscriptionTable>) {
    return this.db.insertInto('billingSubscriptions').values(subscription).returningAll().executeTakeFirstOrThrow();
  }

  createStatusChange(change: Insertable<BillingStatusChangeTable>) {
    return this.db.insertInto('billingStatusChanges').values(change).execute();
  }

  getSubscriptionForUpdate(provider: BillingProviderName, providerSubscriptionId: string) {
    return this.db
      .selectFrom('billingSubscriptions')
      .selectAll()
      .where('provider', '=', provider)
      .where('providerSubscriptionId', '=', providerSubscriptionId)
      .forUpdate()
      .executeTakeFirst();
  }

  getProviderEvent(provider: BillingProviderName, providerEventId: string) {
    return this.db
      .selectFrom('billingProviderEvents')
      .selectAll()
      .where('provider', '=', provider)
      .where('providerEventId', '=', providerEventId)
      .executeTakeFirst();
  }

  getLatestSubscription(billingCustomerId: string) {
    return this.db
      .selectFrom('billingSubscriptions')
      .selectAll()
      .where('billingCustomerId', '=', billingCustomerId)
      .orderBy(sql`"endedAt" IS NULL`, 'desc')
      .orderBy('startedAt', 'desc')
      .limit(1)
      .executeTakeFirst();
  }

  getLatestSubscriptionByUser(userId: string) {
    return this.db
      .selectFrom('billingSubscriptions')
      .innerJoin('billingCustomers', 'billingCustomers.id', 'billingSubscriptions.billingCustomerId')
      .selectAll('billingSubscriptions')
      .where('billingCustomers.userId', '=', userId)
      .orderBy(sql`"billingSubscriptions"."endedAt" IS NULL`, 'desc')
      .orderBy('billingSubscriptions.startedAt', 'desc')
      .limit(1)
      .executeTakeFirst();
  }

  getStatements(billingCustomerId: string) {
    return this.db
      .selectFrom('billingStatements')
      .innerJoin('billingSubscriptions', 'billingSubscriptions.id', 'billingStatements.billingSubscriptionId')
      .selectAll('billingStatements')
      .where('billingSubscriptions.billingCustomerId', '=', billingCustomerId)
      .orderBy('billingStatements.periodStart', 'desc')
      .execute()
      .then((statements) =>
        statements.map((statement) => ({
          ...statement,
          megabyteMonths: Number(statement.megabyteMonths),
          subtotal: Number(statement.subtotal),
          tax: Number(statement.tax),
          total: Number(statement.total),
        })),
      );
  }

  getCustomerStatement(billingCustomerId: string, providerInvoiceId: string) {
    return this.db
      .selectFrom('billingStatements')
      .innerJoin('billingSubscriptions', 'billingSubscriptions.id', 'billingStatements.billingSubscriptionId')
      .select(['billingStatements.status', 'billingStatements.provider'])
      .where('billingSubscriptions.billingCustomerId', '=', billingCustomerId)
      .where('billingStatements.providerInvoiceId', '=', providerInvoiceId)
      .executeTakeFirst();
  }

  updateSubscription(id: string, state: BillingSubscriptionState) {
    return this.db
      .updateTable('billingSubscriptions')
      .set(state)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  saveStatement(statement: Insertable<BillingStatementTable>) {
    return this.db
      .insertInto('billingStatements')
      .values(statement)
      .onConflict((oc) =>
        oc
          .columns(['provider', 'providerInvoiceId'])
          .doUpdateSet((eb) => ({
            status: eb.ref('excluded.status'),
            megabyteMonths: eb.ref('excluded.megabyteMonths'),
            subtotal: eb.ref('excluded.subtotal'),
            tax: eb.ref('excluded.tax'),
            total: eb.ref('excluded.total'),
            documentUrl: eb.ref('excluded.documentUrl'),
            syncedAt: eb.ref('excluded.syncedAt'),
          }))
          .where('billingStatements.syncedAt', '<', statement.syncedAt),
      )
      .execute();
  }
}
