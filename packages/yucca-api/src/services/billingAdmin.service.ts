import { MS_PER_DAY, type BillingAdminAction } from '@common/server';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { RECONCILE_DAYS } from 'src/constants.js';
import { BillingCustomerRepository } from 'src/repositories/billingCustomer.repository.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { BillingSubscriptionRepository } from 'src/repositories/billingSubscription.repository.js';
import { BillingService } from 'src/services/billing.service.js';
import { BillingSubscriptionService } from 'src/services/billingSubscription.service.js';
import { isOpen } from 'src/utils/billing.js';

@Injectable()
export class BillingAdminService {
  constructor(
    private readonly billing: BillingService,
    private readonly customers: BillingCustomerRepository,
    private readonly subscriptions: BillingSubscriptionRepository,
    private readonly provider: BillingProviderRepository,
    private readonly sync: BillingSubscriptionService,
  ) {}

  async act(userId: string, staffSub: string, request: BillingAdminAction): Promise<{ url?: string }> {
    const { action, reason } = request;
    this.billing.ensureEnabled();
    const customer = await this.customers.getCustomerByUser(userId);

    if (!customer || customer.provider !== this.provider.name) {
      throw new NotFoundException('This user has no billing customer');
    }

    await this.subscriptions.recordStaffAction(userId, {
      staffSub,
      reason,
      billingAction: action,
      ...(action === 'resend_statement' ? { invoiceId: request.invoiceId } : {}),
    });

    if (action === 'open_provider') {
      const url = this.provider.getCustomerDashboardUrl(customer.providerCustomerId);

      return { url };
    }

    if (action === 'resend_statement') {
      const statement = await this.subscriptions.getCustomerStatement(customer.id, request.invoiceId);

      if (!statement || statement.provider !== this.provider.name || statement.status === 'draft') {
        throw new ConflictException('Choose a finalised statement for this customer');
      }

      await this.provider.resendStatement(request.invoiceId);
    } else {
      const subscription = await this.subscriptions.getLatestSubscription(customer.id);

      if (!subscription || (action !== 'resync' && !isOpen(subscription))) {
        throw new ConflictException('This user has no eligible subscription');
      }

      const id = subscription.providerSubscriptionId;

      switch (action) {
        case 'cancel_at_period_end': {
          await this.provider.cancel(id);
          break;
        }
        case 'cancel_now': {
          await this.provider.cancelNow(id);
          break;
        }
        case 'reactivate': {
          await this.sync.keep(userId);
          return {};
        }
        case 'resync': {
          break;
        }
      }

      const synced = await this.sync.syncSubscription(id, 'staff billing operation');

      if (action === 'resync') {
        if (!synced) {
          throw new ConflictException('This subscription could not be re-synced');
        }

        const since = new Date(Date.now() - RECONCILE_DAYS * MS_PER_DAY);
        const invoices = await this.provider.getRecentInvoices(id, since);

        for (const invoice of invoices) {
          await this.sync.syncStatement(invoice.providerInvoiceId);
        }
      }
    }

    return {};
  }
}
