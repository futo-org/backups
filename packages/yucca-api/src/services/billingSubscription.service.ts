import { LoggerRepository } from '@common/server/otel';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { PAID_AT_BACKFILL_LIMIT } from 'src/constants.js';
import { DatabaseLock } from 'src/enum.js';
import { BillingCustomerRepository } from 'src/repositories/billingCustomer.repository.js';
import {
  BillingProviderRepository,
  InvalidProviderEventError,
  ProviderEvent,
} from 'src/repositories/billingProvider.repository.js';
import { BillingSubscriptionRepository } from 'src/repositories/billingSubscription.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { BillingInactiveReason, BillingRoute, BillingStatus } from 'src/schema/enum.js';
import { BillingService } from 'src/services/billing.service.js';
import { isOpen, routeForCountry } from 'src/utils/billing.js';

@Injectable()
export class BillingSubscriptionService {
  constructor(
    private readonly billing: BillingService,
    private readonly customers: BillingCustomerRepository,
    private readonly subscriptions: BillingSubscriptionRepository,
    private readonly provider: BillingProviderRepository,
    private readonly database: DatabaseRepository,
    private readonly users: UserRepository,
    private readonly logger: LoggerRepository,
  ) {}

  async handleProviderEvent(rawBody: Buffer | undefined, headers: Record<string, string | string[] | undefined>) {
    this.billing.ensureEnabled();

    let event;

    try {
      event = this.provider.parseEvent(rawBody ?? Buffer.alloc(0), headers);
    } catch (error) {
      if (error instanceof InvalidProviderEventError) {
        this.logger.warn(`Rejected a ${this.provider.name} event: ${error.message}`);
        throw new BadRequestException('Invalid event signature');
      }

      throw error;
    }

    const existingEvent = await this.subscriptions.getProviderEvent(this.provider.name, event.id);

    if (existingEvent) {
      return;
    }

    if (event.problem) {
      this.logger.error(event.problem);
    }

    if (!event.subscriptionId && !event.invoiceId) {
      this.logger.info(`Ignored ${this.provider.name} event ${event.id} (${event.type}): nothing to apply`);
    }

    const fromSubscription = event.subscriptionId
      ? await this.syncSubscription(event.subscriptionId, event.type, event)
      : undefined;
    const fromStatement = event.invoiceId ? await this.syncStatement(event.invoiceId) : undefined;

    await this.subscriptions.createProviderEvent({
      provider: this.provider.name,
      providerEventId: event.id,
      type: event.type,
      occurredAt: event.occurredAt,
      billingSubscriptionId: (fromStatement ?? fromSubscription)?.id ?? null,
    });
  }

  async withdrawPaymentAuthorization(userId: string, id: string) {
    await this.subscriptions.withdrawPaymentAuthorization(userId, id);
  }

  syncSubscription(providerSubscriptionId: string, reason: string, event?: ProviderEvent) {
    return this.database.withLock(DatabaseLock.BillingSubscriptionSync, providerSubscriptionId, async () => {
      const subscription = await this.provider.getSubscription(providerSubscriptionId);

      if (!subscription) {
        this.logger.info(
          `Ignoring subscription ${providerSubscriptionId}: it is for another product, or ${this.provider.name} no longer has it`,
        );
        return;
      }

      const { providerCustomerId, sub, paymentMethodId, ...state } = subscription;
      const customer = await this.getCustomer(providerCustomerId, sub);

      if (!customer) {
        this.logger.warn(`Ignoring subscription ${providerSubscriptionId}: its customer is not linked to an account`);
        return;
      }

      const isBilledInItsCountry =
        state.billingCountry !== null && routeForCountry(state.billingCountry) === state.route;

      if (state.endedAt === null && state.route === BillingRoute.SelfManaged && !isBilledInItsCountry) {
        this.logger.warn(
          `Subscription ${providerSubscriptionId} needs billing country review: ${state.billingCountry} is not a self-payment country`,
        );
      }

      try {
        return await this.subscriptions.withTransaction(async (subscriptions) => {
          const existing = await subscriptions.getSubscriptionForUpdate(this.provider.name, providerSubscriptionId);
          const { paymentFailing, ...providerState } = state;
          const staysInactive =
            paymentFailing &&
            existing?.status === BillingStatus.Inactive &&
            existing.inactiveReason === BillingInactiveReason.PaymentFailed;
          const syncedAt = new Date();
          const next = {
            ...providerState,
            provider: this.provider.name,
            status: staysInactive ? BillingStatus.Inactive : state.status,
            inactiveReason: staysInactive ? BillingInactiveReason.PaymentFailed : state.inactiveReason,
            paymentFailedAt: paymentFailing ? (existing?.paymentFailedAt ?? syncedAt) : null,
            syncedAt,
          };

          const saved = existing
            ? await subscriptions.updateSubscription(existing.id, next)
            : await subscriptions.createSubscription({ ...next, billingCustomerId: customer.id });

          if (event?.checkout?.customerId === providerCustomerId && saved.route === BillingRoute.ProviderMerchant) {
            await subscriptions.completePaymentAuthorization(
              saved,
              event.checkout,
              paymentMethodId ?? null,
              event.occurredAt,
            );
          }
          if (saved.route === BillingRoute.ProviderMerchant) {
            await subscriptions.invalidatePaymentAuthorization(
              saved.id,
              Boolean(saved.cancelAt || saved.endedAt),
              paymentMethodId ?? null,
            );
          }

          if (existing?.status !== saved.status) {
            await subscriptions.createStatusChange({
              billingSubscriptionId: saved.id,
              fromStatus: existing?.status ?? null,
              toStatus: saved.status,
              reason,
            });
          }

          return saved;
        });
      } catch (error) {
        const failure = error as { code?: string } | undefined;

        if (failure?.code !== '23505') {
          throw error;
        }

        this.logger.error(
          `Subscription ${providerSubscriptionId} needs review: customer ${customer.id} already has an open subscription`,
        );
      }
    });
  }

  async cancel(userId: string): Promise<void> {
    this.billing.ensureEnabled();
    const subscription = await this.subscriptions.getLatestSubscriptionByUser(userId);

    if (!isOpen(subscription)) {
      throw new ConflictException('You have no subscription to cancel');
    }

    await this.provider.cancel(subscription.providerSubscriptionId);
    await this.syncSubscription(subscription.providerSubscriptionId, 'customer scheduled cancellation');
  }

  async keep(userId: string): Promise<void> {
    this.billing.ensureEnabled();
    const subscription = await this.subscriptions.getLatestSubscriptionByUser(userId);

    if (!isOpen(subscription) || !subscription.cancelAt || subscription.cancelAt.getTime() <= Date.now()) {
      throw new ConflictException('There is no scheduled cancellation to undo');
    }

    await this.provider.reactivate(subscription.providerSubscriptionId);
    await this.syncSubscription(subscription.providerSubscriptionId, 'scheduled cancellation undone');
  }

  async syncStatement(providerInvoiceId: string) {
    const { providerSubscriptionId } = await this.provider.getInvoice(providerInvoiceId);

    if (!providerSubscriptionId) {
      return;
    }

    const subscription = await this.syncSubscription(providerSubscriptionId, 'invoice update');

    if (!subscription) {
      return;
    }

    return this.database.withLock(DatabaseLock.BillingStatementSync, providerInvoiceId, async () => {
      const invoice = await this.provider.getInvoice(providerInvoiceId);

      await this.subscriptions.saveStatement({
        billingSubscriptionId: subscription.id,
        provider: this.provider.name,
        providerInvoiceId: invoice.providerInvoiceId,
        status: invoice.status,
        periodStart: invoice.periodStart,
        periodEnd: invoice.periodEnd,
        megabyteMonths: invoice.megabyteMonths,
        subtotal: invoice.subtotal,
        tax: invoice.tax,
        total: invoice.total,
        currency: invoice.currency,
        documentUrl: invoice.documentUrl,
        paidAt: invoice.paidAt,
        syncedAt: new Date(),
      });

      if (invoice.status === 'draft' && subscription.endedAt && invoice.periodEnd >= subscription.endedAt) {
        await this.billing.reportFinalUsage(subscription, subscription.endedAt);
      }

      return subscription;
    });
  }

  async backfillPaidAt(limit = PAID_AT_BACKFILL_LIMIT) {
    const statements = await this.subscriptions.getPaidStatementsMissingPaidAt(this.provider.name, limit);

    for (const { providerInvoiceId } of statements) {
      try {
        await this.backfillStatementPaidAt(providerInvoiceId);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Could not backfill the payment time of statement ${providerInvoiceId}: ${message}`);
      } finally {
        await this.subscriptions.markPaidAtChecked(this.provider.name, providerInvoiceId);
      }
    }
  }

  private backfillStatementPaidAt(providerInvoiceId: string) {
    return this.database.withLock(DatabaseLock.BillingStatementSync, providerInvoiceId, async () => {
      const { paidAt } = await this.provider.getInvoice(providerInvoiceId);

      if (paidAt) {
        await this.subscriptions.setStatementPaidAt(this.provider.name, providerInvoiceId, paidAt);
      }
    });
  }

  private async getCustomer(providerCustomerId: string, sub: string | null) {
    const customer = await this.customers.getCustomerByProviderId(this.provider.name, providerCustomerId);

    if (customer || !sub) {
      return customer;
    }

    const user = await this.users.getBySub(sub);

    return user
      ? this.customers.createCustomer({ userId: user.id, provider: this.provider.name, providerCustomerId })
      : undefined;
  }
}
