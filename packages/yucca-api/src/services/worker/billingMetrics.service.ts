import { LoggerRepository, MetricService } from '@common/server/otel';
import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Gauge } from '@opentelemetry/api';
import { env } from 'src/env.js';
import { BillingEntitlementRepository } from 'src/repositories/billingEntitlement.repository.js';
import { BillingProviderRepository, ProviderCurrentPrice } from 'src/repositories/billingProvider.repository.js';
import { BillingSubscriptionRepository } from 'src/repositories/billingSubscription.repository.js';
import { BillingStatus } from 'src/schema/enum.js';
import { estimateMonthlyCost } from 'src/utils/billing.js';
import { entitlementAt } from 'src/utils/entitlement.js';

const toMajorUnits = (minorUnits: number, currency: string) => {
  const format = new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase() });

  return minorUnits / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2);
};

@Injectable()
export class BillingMetricsService implements OnApplicationBootstrap {
  private readonly openSubscriptions: Gauge;
  private readonly expectedMonthlyRevenue: Gauge;
  private readonly reportedProviders = new Set<string>();
  private readonly reportedCurrencies = new Set<string>();

  constructor(
    private logger: LoggerRepository,
    private subscriptions: BillingSubscriptionRepository,
    private entitlements: BillingEntitlementRepository,
    private provider: BillingProviderRepository,
    metricService: MetricService,
  ) {
    this.openSubscriptions = metricService.getGauge('billing_subscriptions', {
      description: 'Subscriptions that have not ended, by billing provider and status',
    });
    this.expectedMonthlyRevenue = metricService.getGauge('billing_expected_monthly_revenue', {
      description:
        "Monthly run-rate before tax, in the currency's major unit: each active, non-entitled payer's current billable bytes at their subscription's price, minimum included",
    });
  }

  async onApplicationBootstrap() {
    if (env.NODE_ENV === 'development') {
      await this.sync();
    }
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async sync() {
    await Promise.all([
      this.syncSubscriptions(),
      this.syncExpectedRevenue().catch((error: unknown) => {
        this.logger.error(error, 'Failed to estimate monthly revenue; skipping');
      }),
    ]);
  }

  private async syncSubscriptions() {
    const counts = await this.subscriptions.countOpenByStatus().catch((error: unknown) => {
      this.logger.error(error, 'Failed to count billing subscriptions; skipping');
      return null;
    });
    if (!counts) {
      return;
    }

    for (const provider of [this.provider.name, ...counts.map((row) => row.provider)]) {
      this.reportedProviders.add(provider);
    }

    for (const provider of this.reportedProviders) {
      for (const status of Object.values(BillingStatus)) {
        const count = counts.find((row) => row.provider === provider && row.status === status)?.count ?? 0;
        this.openSubscriptions.record(count, { provider, status });
      }
    }
  }

  private async syncExpectedRevenue() {
    if (!this.provider.isEnabled()) {
      return;
    }

    const now = new Date();
    const subscribers = await this.subscriptions.getActiveSubscriberUsage();
    const grants = await this.entitlements.getGrants(subscribers.map(({ userId }) => userId));
    const prices = new Map<string, ProviderCurrentPrice>();
    const configured = await this.provider.getCurrentPrice();
    const revenue = new Map([...this.reportedCurrencies, configured.currency].map((currency) => [currency, 0]));

    for (const { userId, providerPriceId, billableBytes } of subscribers) {
      if (entitlementAt(grants.get(userId) ?? [], now)) {
        continue;
      }

      let price = prices.get(providerPriceId);
      if (!price) {
        price = await this.provider.getCurrentPrice(providerPriceId);
        prices.set(providerPriceId, price);
      }

      const { perTerabyteMonth, currency } = price;
      revenue.set(currency, (revenue.get(currency) ?? 0) + estimateMonthlyCost(billableBytes, perTerabyteMonth));
    }

    for (const [currency, amount] of revenue) {
      this.reportedCurrencies.add(currency);
      this.expectedMonthlyRevenue.record(toMajorUnits(amount, currency), { provider: this.provider.name, currency });
    }
  }
}
