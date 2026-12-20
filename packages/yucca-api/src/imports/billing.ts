import { billableBytes, resolveFeatures } from '@common/server';
import { ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import { BillingCustomerRepository } from 'src/repositories/billingCustomer.repository.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { BillingSubscriptionRepository } from 'src/repositories/billingSubscription.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import type { Candidate } from 'src/schema/tables/import.table.js';
import { BillingService } from 'src/services/billing.service.js';
import { estimateMonthlyCost, hasActiveSubscription } from 'src/utils/billing.js';
import { chargeableBytes, waivesMinimum } from 'src/utils/entitlement.js';

export function enabled(features: Record<string, boolean>) {
  return features['restic-import'] && features['connection-restic'] && features.billing;
}
@Injectable()
export class ImportBilling {
  constructor(
    private billing: BillingService,
    private accounts: BillingAccountRepository,
    private customers: BillingCustomerRepository,
    private subscriptions: BillingSubscriptionRepository,
    private provider: BillingProviderRepository,
    private users: UserRepository,
  ) {}
  async check(userId: string, live = true) {
    if (!this.provider.isEnabled() || (await this.billing.getPayerId(userId)) !== userId) {
      return false;
    }
    const user = await this.users.getById(userId);
    if (
      !user ||
      user.disabled ||
      !enabled(
        resolveFeatures(await this.users.getFeatureOverrides(userId), await this.users.getTestingGroupScopes(userId)),
      )
    ) {
      return false;
    }
    const sub = await this.subscriptions.getLatestSubscriptionByUser(userId);
    if (!sub || !hasActiveSubscription(sub) || sub.paymentFailedAt || sub.currentPeriodEnd <= new Date()) {
      return false;
    }
    if (!live) {
      return true;
    }
    const customer = await this.customers.getCustomerByUser(userId);
    return (
      !!customer &&
      customer.id === sub.billingCustomerId &&
      (await this.provider.hasImportPayment(customer.providerCustomerId, sub.providerSubscriptionId))
    );
  }
  async price(userId: string, items: Candidate[]) {
    if ((await this.billing.getPayerId(userId)) !== userId) {
      throw new ForbiddenException('Only the account paying for storage can import backups.');
    }
    if (!this.provider.isEnabled()) {
      throw new ServiceUnavailableException('Billing is unavailable');
    }
    const sub = await this.subscriptions.getLatestSubscriptionByUser(userId);
    const { currency, perTerabyteMonth: rate } = await this.provider.getCurrentPrice(
      hasActiveSubscription(sub) ? sub?.providerPriceId : undefined,
    );
    const usage = await this.accounts.sumBillableBytes(userId);
    const allowance = await this.billing.getEntitlement(userId);
    const estimate = (bytes: number) =>
      waivesMinimum(bytes, allowance) ? 0 : estimateMonthlyCost(chargeableBytes(bytes, allowance), rate);
    const extra = items.reduce((n, c) => n + billableBytes('restic', c.bytes, c.count), 0);
    return { amount: Math.max(0, estimate(usage + extra) - estimate(usage)), currency, rate };
  }
}
