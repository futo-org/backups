import { MS_PER_DAY } from '@common/server';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { RECONCILE_DAYS } from 'src/constants.js';
import { BillingStaffAction } from 'src/enum.js';
import { BillingCustomerRepository } from 'src/repositories/billingCustomer.repository.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { BillingSubscriptionRepository } from 'src/repositories/billingSubscription.repository.js';
import { BillingService } from 'src/services/billing.service.js';
import { BillingSubscriptionService } from 'src/services/billingSubscription.service.js';
import { isOpen } from 'src/utils/billing.js';

type StaffRequest = { userId: string; staffSub: string; reason: string };

@Injectable()
export class BillingAdminService {
  constructor(
    private readonly billing: BillingService,
    private readonly customers: BillingCustomerRepository,
    private readonly subscriptions: BillingSubscriptionRepository,
    private readonly provider: BillingProviderRepository,
    private readonly sync: BillingSubscriptionService,
  ) {}

  async getProviderUrl(request: StaffRequest) {
    const customer = await this.record(request, BillingStaffAction.OpenProvider);

    return { url: this.provider.getCustomerDashboardUrl(customer.providerCustomerId) };
  }

  async resync(request: StaffRequest) {
    const customer = await this.record(request, BillingStaffAction.Resync);
    const subscription = await this.subscriptions.getLatestSubscription(customer.id);

    if (!subscription) {
      throw new ConflictException('This user has no eligible subscription');
    }

    const synced = await this.sync.syncSubscription(subscription.providerSubscriptionId, 'staff billing operation');

    if (!synced) {
      throw new ConflictException('This subscription could not be re-synced');
    }

    const since = new Date(Date.now() - RECONCILE_DAYS * MS_PER_DAY);
    const invoices = await this.provider.getRecentInvoices(subscription.providerSubscriptionId, since);

    for (const invoice of invoices) {
      await this.sync.syncStatement(invoice.providerInvoiceId);
    }
  }

  async cancel(request: StaffRequest & { immediately: boolean }) {
    const action = request.immediately ? BillingStaffAction.CancelNow : BillingStaffAction.CancelAtPeriodEnd;
    const id = await this.getOpenSubscriptionId(await this.record(request, action));

    await (request.immediately ? this.provider.cancelNowAndInvoice(id) : this.provider.cancel(id));
    await this.sync.syncSubscription(id, 'staff billing operation');
  }

  async closeForAccountDeletion(request: StaffRequest) {
    const customer = await this.customers.getCustomerByUser(request.userId);
    if (!customer) {
      return;
    }

    const checkouts = await this.customers.getOpenCheckouts(customer.id);
    const subscription = await this.subscriptions.getLatestSubscription(customer.id);
    const openSubscription = isOpen(subscription) ? subscription : undefined;
    if (checkouts.length === 0 && !openSubscription) {
      return;
    }

    if (!this.provider.isEnabled() || customer.provider !== this.provider.name) {
      throw new ConflictException('This user has open billing that cannot be closed from here');
    }

    for (const checkout of checkouts) {
      await this.provider.closeCheckout(checkout.providerCheckoutId);
      await this.customers.markCheckoutClosed(checkout.id);
    }

    if (!openSubscription) {
      return;
    }

    await this.subscriptions.recordStaffAction(request.userId, {
      staffSub: request.staffSub,
      reason: request.reason,
      billingAction: BillingStaffAction.CancelNow,
    });
    await this.provider.cancelNowAndInvoice(openSubscription.providerSubscriptionId);
    await this.sync.syncSubscription(openSubscription.providerSubscriptionId, 'staff billing operation');
  }

  async reactivate(request: StaffRequest) {
    await this.getOpenSubscriptionId(await this.record(request, BillingStaffAction.Reactivate));
    await this.sync.keep(request.userId);
  }

  async resendStatement(request: StaffRequest & { invoiceId: string }) {
    const customer = await this.record(request, BillingStaffAction.ResendStatement, request.invoiceId);
    const statement = await this.subscriptions.getCustomerStatement(customer.id, request.invoiceId);

    if (!statement || statement.provider !== this.provider.name || statement.status === 'draft') {
      throw new ConflictException('Choose a finalised statement for this customer');
    }

    await this.provider.resendStatement(request.invoiceId);
  }

  private async record(
    { userId, staffSub, reason }: StaffRequest,
    billingAction: BillingStaffAction,
    invoiceId?: string,
  ) {
    this.billing.ensureEnabled();
    const customer = await this.customers.getCustomerByUser(userId);

    if (!customer || customer.provider !== this.provider.name) {
      throw new NotFoundException('This user has no billing customer');
    }

    await this.subscriptions.recordStaffAction(userId, {
      staffSub,
      reason,
      billingAction,
      ...(invoiceId ? { invoiceId } : {}),
    });

    return customer;
  }

  private async getOpenSubscriptionId(customer: { id: string }) {
    const subscription = await this.subscriptions.getLatestSubscription(customer.id);

    if (!subscription || !isOpen(subscription)) {
      throw new ConflictException('This user has no eligible subscription');
    }

    return subscription.providerSubscriptionId;
  }
}
