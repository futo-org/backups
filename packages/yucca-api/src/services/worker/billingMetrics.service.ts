import { MS_PER_DAY } from '@common/server';
import { LoggerRepository, MetricService } from '@common/server/otel';
import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Attributes, Gauge } from '@opentelemetry/api';
import { MB } from 'src/constants.js';
import { env } from 'src/env.js';
import { BillingEntitlementRepository } from 'src/repositories/billingEntitlement.repository.js';
import { BillingMetricsRepository } from 'src/repositories/billingMetrics.repository.js';
import { BillingProviderRepository, ProviderCurrentPrice } from 'src/repositories/billingProvider.repository.js';
import { BillingSubscriptionRepository } from 'src/repositories/billingSubscription.repository.js';
import { BillingInactiveReason, BillingNoticeKind, BillingStatus } from 'src/schema/enum.js';
import { BillingService } from 'src/services/billing.service.js';
import { estimateMonthlyCost } from 'src/utils/billing.js';
import { chargeableBytes, entitlementAt, waivesMinimum } from 'src/utils/entitlement.js';

const toMajorUnits = (minorUnits: number, currency: string) => {
  const format = new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase() });

  return minorUnits / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2);
};

const SUBSCRIPTION_STATES = ['active', 'past_due', 'cancel_scheduled', 'incomplete', 'paused', 'inactive'] as const;
const ENDED_REASONS = [...Object.values(BillingInactiveReason), 'none'];
const OUTSTANDING_STATUSES = ['open', 'uncollectible'];

type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];
type Series = { value: number; attributes: Attributes };

const subscriptionState = (row: {
  status: BillingStatus;
  inactiveReason: BillingInactiveReason | null;
  pastDue: boolean;
  cancelling: boolean;
}): SubscriptionState => {
  if (row.status === BillingStatus.New) {
    return 'incomplete';
  }
  if (row.status === BillingStatus.Inactive) {
    return row.inactiveReason === BillingInactiveReason.PaymentFailed ? 'paused' : 'inactive';
  }
  if (row.pastDue) {
    return 'past_due';
  }

  return row.cancelling ? 'cancel_scheduled' : 'active';
};

const addTo = (totals: Map<string, number>, key: string, value: number) =>
  totals.set(key, (totals.get(key) ?? 0) + value);

@Injectable()
export class BillingMetricsService implements OnApplicationBootstrap {
  private readonly openSubscriptions: Gauge;
  private readonly subscriptionStates: Gauge;
  private readonly endedSubscriptions: Gauge;
  private readonly renewals: Gauge;
  private readonly cancellations: Gauge;
  private readonly customers: Gauge;
  private readonly freeStorage: Record<'claims' | 'payers' | 'granted' | 'covered' | 'stored' | 'info', Gauge>;
  private readonly entitledUsers: Gauge;
  private readonly outstandingStatements: Gauge;
  private readonly outstandingAmount: Gauge;
  private readonly statementAmount: Gauge;
  private readonly unreportedUsageDays: Gauge;
  private readonly unreportedUsageAge: Gauge;
  private readonly usageReportFailures: Gauge;
  private readonly creditAmounts: Gauge;
  private readonly noticesDay: Gauge;
  private readonly noticesMonth: Gauge;
  private readonly periodEstimate: Gauge;
  private readonly carriedOverAmount: Gauge;
  private readonly carriedOverSubscriptions: Gauge;
  private readonly expectedMonthlyRevenue: Gauge;
  private readonly payingStorage: Gauge;
  private readonly reportedCurrencies = new Set<string>();
  private readonly reportedSeries = new Map<Gauge, Map<string, Attributes>>();

  constructor(
    private logger: LoggerRepository,
    private subscriptions: BillingSubscriptionRepository,
    private entitlements: BillingEntitlementRepository,
    private provider: BillingProviderRepository,
    private metrics: BillingMetricsRepository,
    private billing: BillingService,
    metricService: MetricService,
  ) {
    this.openSubscriptions = metricService.getGauge('billing_subscriptions', {
      description: 'Subscriptions that have not ended, by status',
    });
    this.subscriptionStates = metricService.getGauge('billing_subscription_states', {
      description:
        'Subscriptions that have not ended, by state: active, past_due (payment failed, in grace), cancel_scheduled, incomplete (first payment), paused (grace over) or inactive',
    });
    this.endedSubscriptions = metricService.getGauge('billing_subscriptions_ended_30d', {
      description: 'Subscriptions that ended in the last 30 days, by inactive reason',
    });
    this.renewals = metricService.getGauge('billing_renewals_next_7d', {
      description: 'Active subscriptions with no cancellation whose billing period ends in the next 7 days',
    });
    this.cancellations = metricService.getGauge('billing_cancellations_next_7d', {
      description: 'Subscriptions with a cancellation taking effect in the next 7 days',
    });
    this.customers = metricService.getGauge('billing_customers', {
      description: 'Billing customers created with the provider',
    });
    this.freeStorage = {
      info: metricService.getGauge('billing_free_storage_info', {
        description: 'Current free storage sources and their display names',
      }),
      claims: metricService.getGauge('billing_free_storage_claims', {
        description: 'All claims, including revoked and deleted accounts, per offer',
      }),
      payers: metricService.getGauge('billing_free_storage_payers', {
        description: 'Payers currently attributed to each allowance source, including empty accounts',
      }),
      granted: metricService.getGauge('billing_free_storage_granted_bytes', {
        description: 'Effective finite storage allowances, excluding unlimited grants',
      }),
      covered: metricService.getGauge('billing_free_storage_covered_bytes', {
        description:
          'Current billable storage covered by allowances, excluding the included plan storage for base-price bonuses',
      }),
      stored: metricService.getGauge('billing_free_storage_stored_bytes', {
        description: 'Actual stored bytes for attributed payers, including family members and excess storage',
      }),
    };
    this.entitledUsers = metricService.getGauge('billing_entitled_users', {
      description: 'Users whose payer has a storage allowance in force, including users above the allowance',
    });
    this.outstandingStatements = metricService.getGauge('billing_statements_outstanding', {
      description: 'Open or uncollectible statements, by currency and status',
    });
    this.outstandingAmount = metricService.getGauge('billing_statements_outstanding_amount', {
      description: "Total of open or uncollectible statements, tax included, in the currency's major unit",
    });
    this.statementAmount = metricService.getGauge('billing_statements_amount_30d', {
      description:
        "Total of statements paid, or otherwise whose period ended, in the last 30 days, tax included, in the currency's major unit, by status",
    });
    this.unreportedUsageDays = metricService.getGauge('billing_usage_unreported_days', {
      description: 'Daily usage records not yet reported to the provider',
    });
    this.unreportedUsageAge = metricService.getGauge('billing_usage_unreported_oldest_age_seconds', {
      description: 'Seconds since the oldest unreported usage record was recorded, zero when all are reported',
    });
    this.usageReportFailures = metricService.getGauge('billing_usage_report_failures', {
      description: 'Unreported usage records whose last report to the provider failed',
    });
    this.creditAmounts = metricService.getGauge('billing_storage_credit_megabyte_months', {
      description: 'One-time storage credits on existing accounts, grouped by offer or direct issue and amount type',
    });
    this.noticesDay = metricService.getGauge('billing_notices_recorded_24h', {
      description: 'Billing notices recorded in the last 24 hours, by kind, including those recorded without an email',
    });
    this.noticesMonth = metricService.getGauge('billing_notices_recorded_30d', {
      description: 'Billing notices recorded in the last 30 days, by kind, including those recorded without an email',
    });
    this.periodEstimate = metricService.getGauge('billing_current_period_estimate', {
      description:
        "Charge so far for the open billing periods of subscriptions that have not ended, before tax, minimum and carried-over usage included, in the currency's major unit",
    });
    this.carriedOverAmount = metricService.getGauge('billing_carried_over_amount', {
      description:
        "Usage below the minimum charge carried into the open billing periods, before tax, in the currency's major unit",
    });
    this.carriedOverSubscriptions = metricService.getGauge('billing_carried_over_subscriptions', {
      description: 'Subscriptions carrying usage below the minimum charge into their open billing period',
    });
    this.payingStorage = metricService.getGauge('billing_paying_storage_bytes', {
      description:
        'Actual stored bytes of active payers with a positive expected monthly charge, including family and allowance usage',
    });
    this.expectedMonthlyRevenue = metricService.getGauge('billing_expected_monthly_revenue', {
      description:
        "Monthly run-rate before tax, in the currency's major unit: each active payer's current bytes above their free allowance at their subscription's price, minimum included",
    });
  }

  async onApplicationBootstrap() {
    if (env.NODE_ENV === 'development') {
      await this.sync();
      await this.syncOpenPeriods();
    }
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async sync() {
    const now = new Date();

    await Promise.all([
      this.syncSubscriptions(),
      this.attempt('measure free storage', () => this.syncFreeStorage(now)),
      this.attempt('estimate monthly revenue', () => this.syncExpectedRevenue()),
      this.attempt('count billing subscription states', () => this.syncSubscriptionStates(now)),
      this.attempt('count billing customers', () => this.syncCustomers(now)),
      this.attempt('sum billing statements', () => this.syncStatements(now)),
      this.attempt('read usage reporting health', () => this.syncUsageReporting(now)),
      this.attempt('measure storage credits', async () => {
        const credits = await this.metrics.storageCredits(now);
        this.recordSeries(
          this.creditAmounts,
          credits.flatMap((row) =>
            (['issued', 'spent', 'available'] as const).map((kind) => ({
              value: row[kind],
              attributes: { offer_id: row.id, kind },
            })),
          ),
        );
      }),
      this.attempt('count billing notices', () => this.syncNotices(now)),
    ]);
  }

  @Cron(CronExpression.EVERY_HOUR)
  async syncOpenPeriods() {
    await this.attempt('estimate open billing periods', async () => {
      const estimates = new Map<string, number>();
      const carriedAmounts = new Map<string, number>();
      const carriedCounts = new Map<string, number>();

      for (const { id, currency, currentPeriodStart, currentPeriodEnd } of await this.metrics.getOpenSubscriptions()) {
        const estimate = await this.billing.estimate(id, currentPeriodStart, currentPeriodEnd);
        addTo(estimates, currency, estimate.amount);
        addTo(carriedAmounts, currency, estimate.carriedOverAmount);
        addTo(carriedCounts, currency, estimate.carriedOverPeriods > 0 ? 1 : 0);
      }

      const byCurrency = (totals: Map<string, number>, toValue: (value: number, currency: string) => number) =>
        [...totals].map(([currency, value]) => ({ value: toValue(value, currency), attributes: { currency } }));

      this.recordSeries(this.periodEstimate, byCurrency(estimates, toMajorUnits));
      this.recordSeries(this.carriedOverAmount, byCurrency(carriedAmounts, toMajorUnits));
      this.recordSeries(
        this.carriedOverSubscriptions,
        byCurrency(carriedCounts, (count) => count),
      );
    });
  }

  private async attempt(task: string, operation: () => Promise<void>) {
    try {
      await operation();
    } catch (error) {
      this.logger.error(error, `Failed to ${task}; skipping`);
    }
  }

  private recordSeries(gauge: Gauge, series: Series[]) {
    const reported = this.reportedSeries.get(gauge) ?? new Map<string, Attributes>();
    const current = new Map(series.map((entry) => [JSON.stringify(entry.attributes), entry]));

    for (const [key, attributes] of reported) {
      if (!current.has(key)) {
        gauge.record(0, attributes);
      }
    }

    for (const [key, { value, attributes }] of current) {
      gauge.record(value, attributes);
      reported.set(key, attributes);
    }

    this.reportedSeries.set(gauge, reported);
  }

  private async syncSubscriptions() {
    const counts = await this.subscriptions.countOpenByStatus().catch((error: unknown) => {
      this.logger.error(error, 'Failed to count billing subscriptions; skipping');
      return null;
    });
    if (!counts) {
      return;
    }

    for (const status of Object.values(BillingStatus)) {
      this.openSubscriptions.record(counts.find((row) => row.status === status)?.count ?? 0, { status });
    }
  }

  private async syncSubscriptionStates(now: Date) {
    const [rows, ended, upcoming] = await Promise.all([
      this.metrics.countOpenSubscriptionsByState(),
      this.metrics.countEndedSubscriptions(new Date(now.getTime() - 30 * MS_PER_DAY)),
      this.metrics.countUpcoming(now, new Date(now.getTime() + 7 * MS_PER_DAY)),
    ]);

    const states = new Map<string, number>(SUBSCRIPTION_STATES.map((state) => [state, 0]));
    for (const row of rows) {
      addTo(states, subscriptionState(row), row.count);
    }
    for (const [state, count] of states) {
      this.subscriptionStates.record(count, { state });
    }

    for (const reason of ENDED_REASONS) {
      const count = ended.find(({ inactiveReason }) => (inactiveReason ?? 'none') === reason)?.count ?? 0;
      this.endedSubscriptions.record(count, { reason });
    }

    this.renewals.record(upcoming.renewals);
    this.cancellations.record(upcoming.cancellations);
  }

  private async syncCustomers(now: Date) {
    const [customers, entitledUsers] = await Promise.all([
      this.metrics.countCustomers(),
      this.metrics.countEntitledUsers(now),
    ]);

    this.customers.record(customers);
    this.entitledUsers.record(entitledUsers);
  }

  private async syncStatements(now: Date) {
    const [outstanding, recent] = await Promise.all([
      this.metrics.sumOutstandingStatements(),
      this.metrics.sumRecentStatements(new Date(now.getTime() - 30 * MS_PER_DAY), now),
    ]);

    const outstandingSeries = [...new Set(outstanding.map(({ currency }) => currency))].flatMap((currency) =>
      OUTSTANDING_STATUSES.map((status) => {
        const row = outstanding.find((entry) => entry.currency === currency && entry.status === status);
        return { currency, status, count: row?.count ?? 0, total: row?.total ?? 0 };
      }),
    );

    this.recordSeries(
      this.outstandingStatements,
      outstandingSeries.map(({ currency, status, count }) => ({ value: count, attributes: { currency, status } })),
    );
    this.recordSeries(
      this.outstandingAmount,
      outstandingSeries.map(({ currency, status, total }) => ({
        value: toMajorUnits(total, currency),
        attributes: { currency, status },
      })),
    );
    this.recordSeries(
      this.statementAmount,
      recent.map(({ currency, status, total }) => ({
        value: toMajorUnits(total, currency),
        attributes: { currency, status },
      })),
    );
  }

  private async syncUsageReporting(now: Date) {
    const { unreported, failing, oldestCreatedAt } = await this.metrics.getUsageReportingHealth();

    this.unreportedUsageDays.record(unreported);
    this.usageReportFailures.record(failing);
    this.unreportedUsageAge.record(
      oldestCreatedAt ? Math.max(0, Math.round((now.getTime() - oldestCreatedAt.getTime()) / 1000)) : 0,
    );
  }

  private async syncNotices(now: Date) {
    const [day, month] = await Promise.all([
      this.metrics.countNoticesByKind(new Date(now.getTime() - MS_PER_DAY)),
      this.metrics.countNoticesByKind(new Date(now.getTime() - 30 * MS_PER_DAY)),
    ]);

    for (const kind of Object.values(BillingNoticeKind)) {
      this.noticesDay.record(day.find((row) => row.kind === kind)?.count ?? 0, { kind });
      this.noticesMonth.record(month.find((row) => row.kind === kind)?.count ?? 0, { kind });
    }
  }

  private async syncFreeStorage(now: Date) {
    const rows = await this.metrics.freeStorage(now, env.BILLING_MINIMUM_MEGABYTE_MONTHS * MB);
    for (const key of ['claims', 'payers', 'granted', 'covered', 'stored', 'info'] as const) {
      this.recordSeries(
        this.freeStorage[key],
        rows.map((row) => ({
          attributes: { source: row.source, offer_id: row.id, ...(key === 'info' && { offer: row.name }) },
          value: key === 'info' ? 1 : row[key],
        })),
      );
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

    const storage = new Map<string, number>();
    for (const { userId, providerPriceId, billableBytes, storedBytes } of subscribers) {
      const entitlement = entitlementAt(grants.get(userId) ?? [], now);
      const excess = chargeableBytes(billableBytes, entitlement);
      if (waivesMinimum(billableBytes, entitlement)) {
        continue;
      }

      let price = prices.get(providerPriceId);
      if (!price) {
        price = await this.provider.getCurrentPrice(providerPriceId);
        prices.set(providerPriceId, price);
      }

      const { perTerabyteMonth, currency } = price;
      const amount = estimateMonthlyCost(excess, perTerabyteMonth);
      addTo(revenue, currency, amount);
      if (amount > 0) {
        addTo(storage, currency, storedBytes);
      }
    }

    for (const [currency, amount] of revenue) {
      this.reportedCurrencies.add(currency);
      this.expectedMonthlyRevenue.record(toMajorUnits(amount, currency), { currency });
      this.payingStorage.record(storage.get(currency) ?? 0, { currency });
    }
  }
}
