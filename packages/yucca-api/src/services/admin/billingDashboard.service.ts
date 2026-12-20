import { MS_PER_DAY } from '@common/server';
import { Injectable } from '@nestjs/common';
import { BILLING_DELETION_DAYS, BILLING_GRACE_PERIOD_DAYS, BILLING_RETENTION_DAYS } from 'src/constants.js';
import { BillingOverviewDto, BillingPaymentFailureDetailsDto } from 'src/dto/admin/billing.dto.js';
import { env } from 'src/env.js';
import { BillingDashboardRepository } from 'src/repositories/billingDashboard.repository.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { BillingStatus } from 'src/schema/enum.js';
import { BillingService } from 'src/services/billing.service.js';
import { isBackupAllowed, isPaymentFailed } from 'src/utils/billing.js';
import { isCovered } from 'src/utils/entitlement.js';
import { amountForMegabyteMonths, chargedMegabyteMonths } from 'src/utils/usageMath.js';

const BILLING_DASHBOARD_PAGE = 50;
const BILLING_DASHBOARD_RECENT_DAYS = 30;
const BILLING_DASHBOARD_RENEWAL_DAYS = 7;
const BILLING_DASHBOARD_STALE_USAGE_DAYS = 2;
const BILLING_DASHBOARD_CARRY_BATCH = 100;
const BILLING_DASHBOARD_PROVIDER_LOOKUPS = 20;

const daysAfter = (at: Date, days: number) => new Date(at.getTime() + days * MS_PER_DAY);

const latest = (a: Date, b: Date) => (a > b ? a : b);

type SubscriptionRow = Awaited<ReturnType<BillingDashboardRepository['getRenewals']>>['items'][number];

const toSubscriptionRef = (row: SubscriptionRow) => ({
  subscriptionId: row.subscriptionId,
  userId: row.userId,
  email: row.email,
  status: row.status,
  inactiveReason: row.inactiveReason,
  currency: row.currency,
});

const toPeriod = (row: SubscriptionRow) => ({
  ...toSubscriptionRef(row),
  currentPeriodEnd: row.currentPeriodEnd,
  cancelAt: row.cancelAt,
  endedAt: row.endedAt,
});

@Injectable()
export class BillingDashboardService {
  constructor(
    private readonly dashboard: BillingDashboardRepository,
    private readonly billing: BillingService,
    private readonly provider: BillingProviderRepository,
  ) {}

  async getOverview(now = new Date()): Promise<BillingOverviewDto> {
    const recentSince = daysAfter(now, -BILLING_DASHBOARD_RECENT_DAYS);
    const staleBefore = daysAfter(now, -BILLING_DASHBOARD_STALE_USAGE_DAYS);
    const [
      subscriptions,
      customers,
      entitledUsers,
      currentPeriodUsage,
      statementTotals,
      outstanding,
      paymentFailures,
      unreported,
      unreportedSubscriptions,
      carriedOver,
      renewals,
      cancellations,
      retention,
      noticeCounts,
      recentNotices,
    ] = await Promise.all([
      this.dashboard.getSubscriptionCounts(recentSince),
      this.dashboard.countCustomers(),
      this.dashboard.countEntitledUsers(now),
      this.dashboard.getCurrentPeriodUsage(),
      this.dashboard.getStatementTotals(recentSince),
      this.dashboard.getOutstandingStatements(BILLING_DASHBOARD_PAGE),
      this.dashboard.getPaymentFailures(BILLING_DASHBOARD_PAGE),
      this.dashboard.getUnreportedUsageSummary(staleBefore),
      this.dashboard.getUnreportedUsage(staleBefore, BILLING_DASHBOARD_PAGE),
      this.getCarriedOver(),
      this.dashboard.getRenewals(now, daysAfter(now, BILLING_DASHBOARD_RENEWAL_DAYS), BILLING_DASHBOARD_PAGE),
      this.dashboard.getCancellations(recentSince, BILLING_DASHBOARD_PAGE),
      this.getRetention(now),
      this.dashboard.getNoticeCounts(recentSince),
      this.dashboard.getRecentNotices(BILLING_DASHBOARD_PAGE),
    ]);

    return {
      generatedAt: now,
      recentDays: BILLING_DASHBOARD_RECENT_DAYS,
      subscriptions,
      customers,
      entitledUsers,
      currencies: this.toCurrencyTotals(currentPeriodUsage, statementTotals),
      outstanding,
      paymentFailures: {
        total: paymentFailures.total,
        items: paymentFailures.items.map((row) => ({
          ...toSubscriptionRef(row),
          paymentFailedAt: row.paymentFailedAt,
          pausesAt:
            row.status === BillingStatus.Active && row.paymentFailedAt
              ? daysAfter(row.paymentFailedAt, BILLING_GRACE_PERIOD_DAYS)
              : null,
          inactiveSince: row.inactiveSince ? new Date(row.inactiveSince) : null,
        })),
      },
      metering: {
        staleAfterDays: BILLING_DASHBOARD_STALE_USAGE_DAYS,
        unreportedDays: unreported.records,
        staleDays: unreported.stale,
        failingDays: unreported.failing,
        oldestUnreportedDay: unreported.oldestDay,
        subscriptions: {
          total: unreportedSubscriptions.total,
          items: unreportedSubscriptions.items.map((row) => ({
            ...toSubscriptionRef(row),
            days: row.days,
            oldestDay: row.oldestDay,
            reportAttempts: row.reportAttempts,
            lastReportError: row.lastReportError,
          })),
        },
      },
      carriedOver,
      renewals: { total: renewals.total, items: renewals.items.map((row) => toPeriod(row)) },
      cancellations: { total: cancellations.total, items: cancellations.items.map((row) => toPeriod(row)) },
      retention,
      notices: { counts: noticeCounts, recent: recentNotices },
    };
  }

  async getPaymentFailureDetails(): Promise<BillingPaymentFailureDetailsDto> {
    if (!this.provider.isEnabled()) {
      return { enabled: false, unavailable: 0, items: [] };
    }

    const { items } = await this.dashboard.getPaymentFailures(BILLING_DASHBOARD_PROVIDER_LOOKUPS);
    const results = await Promise.allSettled(
      items
        .filter((row) => row.provider === this.provider.name)
        .map(async ({ subscriptionId, providerSubscriptionId }) => {
          const failure = await this.provider.getPaymentFailure(providerSubscriptionId);

          return failure && { subscriptionId, ...failure };
        }),
    );

    return {
      enabled: true,
      unavailable: results.filter((result) => result.status === 'rejected').length,
      items: results.flatMap((result) => (result.status === 'fulfilled' && result.value ? [result.value] : [])),
    };
  }

  private toCurrencyTotals(
    usage: Awaited<ReturnType<BillingDashboardRepository['getCurrentPeriodUsage']>>,
    statements: Awaited<ReturnType<BillingDashboardRepository['getStatementTotals']>>,
  ) {
    const totals = new Map<string, BillingOverviewDto['currencies'][number]>();
    const forCurrency = (currency: string) => {
      const existing = totals.get(currency);

      if (existing) {
        return existing;
      }

      const created = { currency, currentPeriodEstimate: 0, outstanding: 0, outstandingCount: 0, paidRecently: 0 };
      totals.set(currency, created);

      return created;
    };

    for (const { currency, megabyteMonths, funded, days, entitledDays, unitAmountDecimal } of usage) {
      const charged = chargedMegabyteMonths(
        [{ megabyteMonths, funded, entitled: days > 0 && days === entitledDays }],
        env.BILLING_MINIMUM_MEGABYTE_MONTHS,
        env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE,
        unitAmountDecimal,
      );

      forCurrency(currency).currentPeriodEstimate += amountForMegabyteMonths(charged, unitAmountDecimal);
    }

    for (const { currency, outstanding, outstandingCount, paid } of statements) {
      Object.assign(forCurrency(currency), { outstanding, outstandingCount, paidRecently: paid });
    }

    return [...totals.values()]
      .filter((row) => row.currentPeriodEstimate > 0 || row.outstanding > 0 || row.paidRecently > 0)
      .toSorted((a, b) => a.currency.localeCompare(b.currency));
  }

  private async getCarriedOver(): Promise<BillingOverviewDto['carriedOver']> {
    const items: BillingOverviewDto['carriedOver']['items'] = [];
    let total = 0;

    for (let offset = 0; ; offset += BILLING_DASHBOARD_CARRY_BATCH) {
      const candidates = await this.dashboard.getCarryCandidates(BILLING_DASHBOARD_CARRY_BATCH, offset);
      const carrying = await this.getCarryingBalances(candidates);

      total += carrying.length;
      items.push(...carrying.slice(0, BILLING_DASHBOARD_PAGE - items.length));

      if (candidates.length < BILLING_DASHBOARD_CARRY_BATCH) {
        return { total, items };
      }
    }
  }

  private async getCarryingBalances(
    candidates: Awaited<ReturnType<BillingDashboardRepository['getCarryCandidates']>>,
  ): Promise<BillingOverviewDto['carriedOver']['items']> {
    const balances = await Promise.all(
      candidates.map(async (row) => ({
        row,
        carried: await this.billing.getCarriedOver(row.subscriptionId, row.currentPeriodStart),
      })),
    );

    return balances
      .filter(({ carried }) => carried.periods > 0)
      .map(({ row, carried }) => ({
        ...toSubscriptionRef(row),
        periods: carried.periods,
        megabyteMonths: carried.megabyteMonths,
        amount: carried.unitAmountDecimal
          ? amountForMegabyteMonths(carried.chargedMegabyteMonths, carried.unitAmountDecimal)
          : 0,
        currentPeriodEnd: row.currentPeriodEnd,
      }));
  }

  private async getRetention(now: Date): Promise<BillingOverviewDto['retention']> {
    const stopped = await this.dashboard.getStoppedSubscriptions(daysAfter(now, -BILLING_DELETION_DAYS));
    const covered = await this.getCoveredUserIds(
      stopped.flatMap(({ userId }) => (userId ? [userId] : [])),
      now,
    );
    const retained = stopped
      .filter(({ userId }) => !userId || !covered.has(userId))
      .flatMap((row) => {
        const stoppedAt = this.stoppedAt(row);

        return stoppedAt
          ? [
              {
                ...toSubscriptionRef(row),
                stoppedAt,
                keptUntil: daysAfter(stoppedAt, BILLING_RETENTION_DAYS),
                deletedBy: daysAfter(stoppedAt, BILLING_DELETION_DAYS),
              },
            ]
          : [];
      })
      .filter(({ deletedBy }) => deletedBy > now)
      .toSorted((a, b) => a.deletedBy.getTime() - b.deletedBy.getTime());
    const page = retained.slice(0, BILLING_DASHBOARD_PAGE);
    const notices = await this.dashboard.getLatestNotices(page.flatMap(({ userId }) => (userId ? [userId] : [])));

    return {
      total: retained.length,
      items: page.map((item) => ({ ...item, lastNotice: (item.userId && notices.get(item.userId)) || null })),
    };
  }

  private async getCoveredUserIds(userIds: string[], now: Date) {
    const familyPayers = await this.dashboard.getFamilyPayers(userIds);
    const payerIds = [...new Set([...userIds, ...familyPayers.values()])];
    const [grants, payerSubscriptions, holders] = await Promise.all([
      this.billing.getCurrentEntitlements(payerIds, now),
      this.dashboard.getLatestSubscriptions(payerIds),
      this.dashboard.getCreditHolderIds(payerIds),
    ]);
    const prepaid = new Set<string>();
    for (const id of holders) {
      if (!isPaymentFailed(payerSubscriptions.get(id)) && (await this.billing.hasCreditAccess(id, now))) {
        prepaid.add(id);
      }
    }
    const isEntitled = (id: string) => prepaid.has(id) || isCovered(grants.get(id)?.withoutSubscription);

    return new Set(
      userIds.filter((userId) => {
        const payerId = familyPayers.get(userId);

        return payerId ? isBackupAllowed(payerSubscriptions.get(payerId)) || isEntitled(payerId) : isEntitled(userId);
      }),
    );
  }

  private stoppedAt(row: { endedAt: Date | null; inactiveSince: Date | null; paymentFailedAt: Date | null }) {
    if (row.endedAt) {
      return env.BILLING_STARTS_AT ? latest(env.BILLING_STARTS_AT, row.endedAt) : null;
    }

    if (row.inactiveSince) {
      return new Date(row.inactiveSince);
    }

    return row.paymentFailedAt ? daysAfter(row.paymentFailedAt, BILLING_GRACE_PERIOD_DAYS) : null;
  }
}
