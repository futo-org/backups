import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import type { ProviderEvent } from 'src/repositories/billingProvider.repository.js';
import { inTransaction } from 'src/repositories/transaction.js';
import { AuditAction, BillingInactiveReason, BillingProviderName, BillingStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { AuditLogDetail } from 'src/schema/tables/auditLog.table.js';
import { BillingProviderEventTable } from 'src/schema/tables/billingProviderEvent.table.js';
import { BillingStatementTable } from 'src/schema/tables/billingStatement.table.js';
import { BillingStatusChangeTable } from 'src/schema/tables/billingStatusChange.table.js';
import { BillingSubscriptionTable } from 'src/schema/tables/billingSubscription.table.js';
import { BillingSubscriptionState, BillingSubscriptionWithCustomer } from 'src/types/billing.js';

@Injectable()
export class BillingSubscriptionRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  withTransaction<T>(operation: (subscriptions: BillingSubscriptionRepository) => Promise<T>) {
    return inTransaction(this.db, (transaction) => operation(new BillingSubscriptionRepository(transaction)));
  }

  getPaymentAuthorization(billingSubscriptionId: string, userId: string) {
    return this.db
      .selectFrom('billingPaymentAuthorizations')
      .select('id')
      .where('billingSubscriptionId', '=', billingSubscriptionId)
      .where('userId', '=', userId)
      .where('revokedAt', 'is', null)
      .executeTakeFirst();
  }

  completePaymentAuthorization(
    subscription: { id: string; billingCustomerId: string; provider: BillingProviderName },
    checkout: NonNullable<ProviderEvent['checkout']>,
    method: string | null,
    completedAt: Date,
  ) {
    const session = this.db
      .selectFrom('billingCheckouts')
      .select('id')
      .where('provider', '=', subscription.provider)
      .where('billingCustomerId', '=', subscription.billingCustomerId)
      .where('providerCheckoutId', '=', checkout.id);
    return this.db
      .updateTable('billingPaymentAuthorizations')
      .set({
        billingSubscriptionId: subscription.id,
        completedAt,
        billingCountry: checkout.country,
        providerPaymentMethodId: method,
        providerSetupIntentId: checkout.setupIntentId,
      })
      .where('billingCheckoutId', '=', session)
      .where('billingSubscriptionId', 'is', null)
      .where('revokedAt', 'is', null)
      .execute();
  }

  invalidatePaymentAuthorization(billingSubscriptionId: string, cancelled: boolean, method: string | null) {
    return this.db
      .updateTable('billingPaymentAuthorizations')
      .set({ revokedAt: new Date(), revocationReason: cancelled ? 'subscription_cancelled' : 'payment_method_changed' })
      .where('billingSubscriptionId', '=', billingSubscriptionId)
      .where('revokedAt', 'is', null)
      .$if(!cancelled, (qb) => qb.where(sql<boolean>`"providerPaymentMethodId" IS DISTINCT FROM ${method}`))
      .execute();
  }

  withdrawPaymentAuthorization(userId: string, id: string) {
    const owned = this.db
      .selectFrom('billingSubscriptions')
      .innerJoin('billingCustomers', 'billingCustomers.id', 'billingSubscriptions.billingCustomerId')
      .select('billingSubscriptions.id')
      .where('billingCustomers.userId', '=', userId);
    return this.db
      .updateTable('billingPaymentAuthorizations')
      .set({ revokedAt: new Date(), revocationReason: 'withdrawn' })
      .where('id', '=', id)
      .where('billingSubscriptionId', 'in', owned)
      .where('userId', '=', userId)
      .where('revokedAt', 'is', null)
      .execute();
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

  getSubscriptionsToReconcile(since: Date): Promise<BillingSubscriptionWithCustomer[]> {
    return this.db
      .selectFrom('billingSubscriptions')
      .innerJoin('billingCustomers', 'billingCustomers.id', 'billingSubscriptions.billingCustomerId')
      .selectAll('billingSubscriptions')
      .select(['billingCustomers.userId', 'billingCustomers.providerCustomerId'])
      .where((eb) =>
        eb.or([eb('billingSubscriptions.endedAt', 'is', null), eb('billingSubscriptions.endedAt', '>=', since)]),
      )
      .execute();
  }

  async countOpenByStatus() {
    const rows = await this.db
      .selectFrom('billingSubscriptions')
      .select(['status', (eb) => eb.fn.countAll<string>().as('count')])
      .where('endedAt', 'is', null)
      .groupBy('status')
      .execute();

    return rows.map(({ status, count }) => ({ status, count: Number(count) }));
  }

  async getActiveSubscriberUsage() {
    const rows = await this.db
      .selectFrom('billingSubscriptions')
      .innerJoin('billingCustomers', 'billingCustomers.id', 'billingSubscriptions.billingCustomerId')
      .innerJoinLateral(
        (eb) =>
          eb
            .selectFrom('connections')
            .innerJoin('connectionMetrics', 'connectionMetrics.connectionId', 'connections.id')
            .select((inner) => [
              inner.fn.sum<string | null>('connectionMetrics.billableBytes').as('billableBytes'),
              inner.fn.sum<string | null>('connectionMetrics.sizeBytes').as('storedBytes'),
            ])
            .where((inner) =>
              inner.or([
                inner('connections.userId', '=', inner.ref('billingCustomers.userId')),
                inner(
                  'connections.userId',
                  'in',
                  inner
                    .selectFrom('billingAccountMembers')
                    .innerJoin('billingAccounts', 'billingAccounts.id', 'billingAccountMembers.billingAccountId')
                    .select('billingAccountMembers.userId')
                    .whereRef('billingAccounts.ownerId', '=', 'billingCustomers.userId'),
                ),
              ]),
            )
            .as('usage'),
        (join) => join.onTrue(),
      )
      .select([
        'billingCustomers.userId',
        'billingSubscriptions.providerPriceId',
        'usage.billableBytes',
        'usage.storedBytes',
      ])
      .where('billingSubscriptions.status', '=', BillingStatus.Active)
      .where('billingSubscriptions.endedAt', 'is', null)
      .where('billingCustomers.userId', 'is not', null)
      .execute();

    return rows.map(({ userId, providerPriceId, billableBytes, storedBytes }) => ({
      userId: userId!,
      providerPriceId,
      billableBytes: Number(billableBytes ?? 0),
      storedBytes: Number(storedBytes ?? 0),
    }));
  }

  getStatements(billingCustomerId: string) {
    return this.db
      .selectFrom('billingStatements')
      .innerJoin('billingSubscriptions', 'billingSubscriptions.id', 'billingStatements.billingSubscriptionId')
      .selectAll('billingStatements')
      .select([
        'billingSubscriptions.currentPeriodStart',
        'billingSubscriptions.cancelAt',
        'billingSubscriptions.endedAt',
      ])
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

  getStatementPeriodsBefore(billingSubscriptionId: string, before: Date) {
    return this.db
      .selectFrom('billingStatements')
      .select(['periodStart', 'periodEnd', 'status', 'total'])
      .where('billingSubscriptionId', '=', billingSubscriptionId)
      .where('periodEnd', '<=', before)
      .orderBy('periodStart')
      .execute();
  }

  getPaidStatementsMissingPaidAt(provider: BillingProviderName, limit: number) {
    return this.db
      .selectFrom('billingStatements')
      .select('providerInvoiceId')
      .where('provider', '=', provider)
      .where('status', '=', 'paid')
      .where('paidAt', 'is', null)
      .orderBy('paidAtCheckedAt', (ob) => ob.asc().nullsFirst())
      .orderBy('syncedAt')
      .orderBy('id')
      .limit(limit)
      .execute();
  }

  setStatementPaidAt(provider: BillingProviderName, providerInvoiceId: string, paidAt: Date) {
    return this.db
      .updateTable('billingStatements')
      .set({ paidAt })
      .where('provider', '=', provider)
      .where('providerInvoiceId', '=', providerInvoiceId)
      .where('status', '=', 'paid')
      .where('paidAt', 'is', null)
      .execute();
  }

  markPaidAtChecked(provider: BillingProviderName, providerInvoiceId: string) {
    return this.db
      .updateTable('billingStatements')
      .set({ paidAtCheckedAt: sql<Date>`now()` })
      .where('provider', '=', provider)
      .where('providerInvoiceId', '=', providerInvoiceId)
      .execute();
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

  recordStaffAction(userId: string, detail: AuditLogDetail) {
    return this.db.insertInto('auditLog').values({ action: AuditAction.BillingAdmin, userId, detail }).execute();
  }

  getStatementPeriod(billingSubscriptionId: string, at: Date) {
    return this.db
      .selectFrom('billingStatements')
      .select(['periodStart', 'periodEnd'])
      .where('billingSubscriptionId', '=', billingSubscriptionId)
      .where('periodStart', '<=', at)
      .where('periodEnd', '>', at)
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
            paidAt: eb.ref('excluded.paidAt'),
            syncedAt: eb.ref('excluded.syncedAt'),
          }))
          .where('billingStatements.syncedAt', '<', statement.syncedAt),
      )
      .execute();
  }

  inactivatePaymentFailed(failedBefore: Date, reason: string) {
    return inTransaction(this.db, async (trx) => {
      const inactivated = await trx
        .updateTable('billingSubscriptions')
        .set({ status: BillingStatus.Inactive, inactiveReason: BillingInactiveReason.PaymentFailed })
        .where('status', '=', BillingStatus.Active)
        .where('paymentFailedAt', '<=', failedBefore)
        .returning('id')
        .execute();

      if (inactivated.length === 0) {
        return 0;
      }

      await trx
        .insertInto('billingStatusChanges')
        .values(
          inactivated.map(({ id }) => ({
            billingSubscriptionId: id,
            fromStatus: BillingStatus.Active,
            toStatus: BillingStatus.Inactive,
            reason,
          })),
        )
        .execute();

      return inactivated.length;
    });
  }
}
