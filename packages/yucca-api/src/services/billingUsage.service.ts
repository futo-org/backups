import { billableBytes, FeatureFlags, MS_PER_DAY, stagesGranting } from '@common/server';
import { LoggerRepository } from '@common/server/otel';
import { Injectable } from '@nestjs/common';
import { BILLING_GRACE_PERIOD_DAYS, NEVER_METERED, RECONCILE_DAYS } from 'src/constants.js';
import { env } from 'src/env.js';
import { BillingEntitlementRepository } from 'src/repositories/billingEntitlement.repository.js';
import { BillingProviderRepository, ProviderPrice } from 'src/repositories/billingProvider.repository.js';
import { BillingSubscriptionRepository } from 'src/repositories/billingSubscription.repository.js';
import { BillingUsageRepository } from 'src/repositories/billingUsage.repository.js';
import { EmailAudienceRepository } from 'src/repositories/emailAudience.repository.js';
import { StorageCreditRepository } from 'src/repositories/storageCredit.repository.js';
import { BillingInactiveReason, BillingStatus } from 'src/schema/enum.js';
import { BillingService } from 'src/services/billing.service.js';
import { BillingSubscriptionService } from 'src/services/billingSubscription.service.js';
import { RepositoryReading, UnreportedUsage } from 'src/types/billing.js';
import { isChargeDue, isEndingPeriod } from 'src/utils/billing.js';
import { chargeableBytes, entitlementDuring, waivesMinimum } from 'src/utils/entitlement.js';
import {
  addUtcDays,
  amountForMegabyteMonths,
  chargedMegabyteMonths,
  dayMegabyteMonths,
  firstUsageDayFrom,
  startOfUtcDay,
  toUtcDay,
  utcDaysBetween,
} from 'src/utils/usageMath.js';

@Injectable()
export class BillingUsageService {
  constructor(
    private readonly billing: BillingService,
    private readonly billingSubscriptions: BillingSubscriptionService,
    private readonly subscriptions: BillingSubscriptionRepository,
    private readonly usage: BillingUsageRepository,
    private readonly provider: BillingProviderRepository,
    private readonly entitlements: BillingEntitlementRepository,
    private readonly credits: StorageCreditRepository,
    private readonly audience: EmailAudienceRepository,
    private readonly logger: LoggerRepository,
  ) {}

  async runJobs(now: Date) {
    await this.inactivatePaymentFailed(now);
    await this.reconcile(now);
    await this.billingSubscriptions.backfillPaidAt();
    await this.recordUsage(now);
    await this.reportUsage(now);
  }

  private async inactivatePaymentFailed(now: Date) {
    const cutoff = new Date(now.getTime() - BILLING_GRACE_PERIOD_DAYS * MS_PER_DAY);
    const count = await this.subscriptions.inactivatePaymentFailed(cutoff, 'grace period ended');

    if (count > 0) {
      this.logger.info(`Made ${count} subscriptions inactive after a failed payment`);
    }
  }

  private async recordUsage(now: Date) {
    const today = toUtcDay(now);
    const meteredUntil = await this.usage.getLatestMeterReadings();

    for (const [cluster, latest] of meteredUntil) {
      if (latest < startOfUtcDay(today)) {
        this.logger.warn(`Storage cluster ${cluster} has no meter readings since ${latest.toISOString()}`);
      }
    }

    const endedSince = new Date(now.getTime() - this.provider.usageLimits.maxEventAgeDays * MS_PER_DAY);
    const prices = new Map<string, ProviderPrice>();
    const subscriptions = await this.usage.getSubscriptionsToRecord(endedSince);
    const byUser = new Map<string, typeof subscriptions>();
    for (const subscription of subscriptions) {
      if (subscription.userId) {
        const group = byUser.get(subscription.userId) ?? [];
        group.push(subscription);
        byUser.set(subscription.userId, group);
      }
    }
    const subscriptionOn = (ownerId: string, day: string) =>
      byUser
        .get(ownerId)
        ?.find(
          ({ status, startedAt, endedAt }) =>
            status !== BillingStatus.New &&
            firstUsageDayFrom(startedAt) <= day &&
            (endedAt === null || day < firstUsageDayFrom(endedAt)),
        );

    // Use the same UTC noon cutoff as subscription starts and ends, even on late meter readings.
    const activeOn = (ownerId: string, day: string) => {
      const subscription = subscriptionOn(ownerId, day);
      if (!subscription) {
        return false;
      }
      const { statusChanges, status } = subscription;
      const latest = statusChanges.find(({ changedAt }) => firstUsageDayFrom(changedAt) <= day);
      if (latest && latest.toStatus !== BillingStatus.New) {
        return latest.toStatus === BillingStatus.Active;
      }
      // Checkout can straddle noon. A confirmed subscription is billed from startedAt,
      // so apply its first settled status to the same days as the first usage record.
      const first = statusChanges.findLast((change) => change.toStatus !== BillingStatus.New);
      const initial = first?.fromStatus && first.fromStatus !== BillingStatus.New ? first.fromStatus : first?.toStatus;
      return (initial ?? status) === BillingStatus.Active;
    };

    const creditPayers = await this.credits.payers();
    const enabled = new Set<string>();
    if (creditPayers.size > 0 && env.BILLING_STARTS_AT && env.BILLING_STARTS_AT < now) {
      const flag = FeatureFlags.billing;
      const audience = await this.audience.usersWithFlag(flag.key, flag.default, stagesGranting(flag.stage), false);
      for (const { userId } of audience) {
        if (userId && creditPayers.has(userId)) {
          enabled.add(userId);
        }
      }
    }

    // A payer may start or end a subscription while readings are delayed. Walk each
    // gap before the next subscription and stop at the first unrecorded paid day.
    const recordCreditGap = async (userId: string, until: string) => {
      const wallet = creditPayers.get(userId);
      if (!wallet || !enabled.has(userId) || !env.BILLING_STARTS_AT) {
        return true;
      }
      const { first, latest } = wallet;
      const from = [toUtcDay(env.BILLING_STARTS_AT), latest ? addUtcDays(toUtcDay(latest), 1) : toUtcDay(first)]
        .toSorted()
        .at(-1)!;
      if (from >= until) {
        return true;
      }
      const stays = await this.usage.getFamilyStays(userId, startOfUtcDay(from));
      const ownerGrants = await this.entitlements.getGrants([userId]);
      const rules = ownerGrants.get(userId) ?? [];
      for (const day of utcDaysBetween(from, until)) {
        const paid = subscriptionOn(userId, day);
        if (paid) {
          if (!paid.lastRecordedDay || paid.lastRecordedDay < day) {
            return false;
          }
          continue;
        }
        const start = startOfUtcDay(day);
        const end = startOfUtcDay(addUtcDays(day, 1));
        const present = stays.filter((s) => s.joinedAt < end && (!s.leftAt || s.leftAt > start));
        const family = await this.usage.getFamilyUserIdsDuring(userId, start, end);
        const billed = await this.usage.getBilledUserIds(day);
        const userIds = family.filter((id) => {
          const owner = present.find((s) => s.userId === id)?.ownerId;
          return !billed.has(id) && (!owner || owner === userId) && !subscriptionOn(id, day);
        });
        const clusters = userIds.length > 0 ? await this.usage.getStorageClusterCodes(userIds) : [];
        if (clusters.some((cluster) => (meteredUntil.get(cluster) ?? NEVER_METERED) < end)) {
          return false;
        }
        const bytes = userIds.length > 0 ? await this.billableBytesForDay(userIds, start, end) : 0;
        const allowance = entitlementDuring(
          rules.filter((g) => !g.requiresSubscription),
          start,
          end,
        );
        const excessBytes = chargeableBytes(bytes, allowance);
        await this.credits.record({ userId, day: start, userIds, excessBytes });
        wallet.latest = start;
      }
      return true;
    };

    for (const subscription of subscriptions.toSorted((a, b) => a.startedAt.getTime() - b.startedAt.getTime())) {
      const ownerId = subscription.userId;

      if (!ownerId || subscription.status === BillingStatus.New) {
        continue;
      }

      let price = prices.get(subscription.providerPriceId);

      if (!price) {
        try {
          price = await this.provider.getPrice(subscription.providerPriceId);
        } catch (error) {
          this.logger.error(error, `Usage for subscription ${subscription.id} waits until its price can be read`);
          continue;
        }

        prices.set(subscription.providerPriceId, price);
      }

      const firstDay = subscription.lastRecordedDay
        ? addUtcDays(subscription.lastRecordedDay, 1)
        : firstUsageDayFrom(subscription.startedAt);
      const billingStartDay = env.BILLING_STARTS_AT ? toUtcDay(env.BILLING_STARTS_AT) : firstDay;
      const from = [firstDay, billingStartDay].toSorted().at(-1) ?? firstDay;
      if (!(await recordCreditGap(ownerId, [from, today].toSorted()[0]))) {
        continue;
      }
      const stays = await this.usage.getFamilyStays(ownerId, startOfUtcDay(from));
      const familyIds = [...new Set([ownerId, ...stays.map(({ userId }) => userId)])];
      const grants = await this.entitlements.getGrants([...familyIds, ...stays.map((stay) => stay.ownerId)]);
      const clusters = await this.usage.getStorageClusterCodes(familyIds);
      const [until] = [
        today,
        subscription.endedAt ? firstUsageDayFrom(subscription.endedAt) : today,
        ...clusters.map((cluster) => toUtcDay(meteredUntil.get(cluster) ?? NEVER_METERED)),
      ].toSorted();

      for (const day of utcDaysBetween(from, until)) {
        const dayStart = startOfUtcDay(day);
        const dayEnd = startOfUtcDay(addUtcDays(day, 1));
        const alreadyBilled = await this.usage.getBilledUserIds(day);
        const dayGrants = new Map(
          [...grants].map(([id, rules]) => {
            const eligible = rules.filter((grant) => !grant.requiresSubscription || activeOn(id, day));
            return [id, entitlementDuring(eligible, dayStart, dayEnd)];
          }),
        );
        let waitingForReadings = false;
        for (const [id, grant] of dayGrants) {
          if (
            grant?.freeGigabytes === undefined ||
            subscriptionOn(id, day) ||
            !stays.some(
              (stay) => stay.ownerId === id && stay.joinedAt < dayEnd && (!stay.leftAt || stay.leftAt > dayStart),
            )
          ) {
            continue;
          }
          const family = await this.usage.getFamilyUserIdsDuring(id, dayStart, dayEnd);
          const familyClusters = await this.usage.getStorageClusterCodes(family);
          if (familyClusters.some((cluster) => (meteredUntil.get(cluster) ?? NEVER_METERED) < dayEnd)) {
            waitingForReadings = true;
            break;
          }
          const peak = await this.billableBytesForDay(family, dayStart, dayEnd);
          if (chargeableBytes(peak, grant) > 0) {
            dayGrants.delete(id);
          }
        }
        // Recording any later day would advance lastRecordedDay past this missing peak.
        if (waitingForReadings) {
          break;
        }

        const payerOf = (userId: string) => {
          const owners = stays
            .filter((stay) => stay.userId === userId && stay.joinedAt < dayEnd)
            .filter(({ leftAt }) => leftAt === null || leftAt > dayStart)
            .map((stay) => stay.ownerId);

          return [...owners, userId].find((id) => subscriptionOn(id, day) || dayGrants.get(id));
        };
        const userIds = familyIds.filter((userId) => payerOf(userId) === ownerId && !alreadyBilled.has(userId));
        const ownerPayerId = payerOf(ownerId);

        const bytes = userIds.length > 0 ? await this.billableBytesForDay(userIds, dayStart, dayEnd) : 0;
        const familyGrant = ownerPayerId && ownerPayerId !== ownerId ? dayGrants.get(ownerPayerId) : null;
        const entitlement = dayGrants.get(ownerId) ?? familyGrant;
        const excess = chargeableBytes(bytes, entitlement);
        const entitled = (!!familyGrant && userIds.length === 0) || waivesMinimum(bytes, entitlement);
        const record = {
          billingSubscriptionId: subscription.id,
          userIds,
          billableBytes: bytes,
          entitled,
          megabyteMonths: dayMegabyteMonths(excess),
          unitAmountDecimal: price.unitAmountDecimal,
          currency: price.currency,
        };
        const wallet = creditPayers.get(ownerId);
        if (!env.BILLING_STARTS_AT || !wallet || wallet.first >= dayEnd) {
          await this.usage.createUsageRecord({ ...record, day });
          continue;
        }
        const noon = new Date(dayStart.getTime() + MS_PER_DAY / 2);
        const cycle =
          noon >= subscription.currentPeriodStart && noon < subscription.currentPeriodEnd
            ? subscription
            : await this.subscriptions.getStatementPeriod(subscription.id, noon);
        if (!cycle) {
          break;
        }
        const periodStart = startOfUtcDay(
          firstUsageDayFrom('periodStart' in cycle ? cycle.periodStart : cycle.currentPeriodStart),
        );
        const periodEnd = startOfUtcDay(
          firstUsageDayFrom('periodEnd' in cycle ? cycle.periodEnd : cycle.currentPeriodEnd),
        );
        await this.credits.record(
          {
            userId: ownerId,
            day: dayStart,
            userIds,
            excessBytes: excess,
          },
          {
            period: { periodStart, periodEnd, anchorDay: periodStart.getUTCDate() },
            record: { ...record, day: dayStart },
          },
        );
        wallet.latest = dayStart;
      }
    }
    for (const userId of enabled) {
      await recordCreditGap(userId, today);
    }
  }

  private async billableBytesForDay(userIds: string[], from: Date, until: Date) {
    const latest = new Map<string, RepositoryReading>();
    let peak = 0;
    const earliestBaselineAt = new Date(from.getTime() - MS_PER_DAY);
    const { opening, during } = await this.usage.getRepositoryReadings(userIds, from, until, earliestBaselineAt);

    if (during.length === 0) {
      return 0;
    }

    const readings = [...opening, ...during];

    for (const [index, reading] of readings.entries()) {
      latest.set(reading.repositoryId, reading);
      if (readings[index + 1]?.timestamp.getTime() === reading.timestamp.getTime()) {
        continue;
      }

      const connections = new Map<string, { type: string; sizeBytes: number; objectCount: number }>();

      for (const { connectionId, connectionType, sizeBytes, objectCount } of latest.values()) {
        const connection = connections.get(connectionId) ?? { type: connectionType, sizeBytes: 0, objectCount: 0 };
        connection.sizeBytes += sizeBytes;
        connection.objectCount += objectCount;
        connections.set(connectionId, connection);
      }

      const total = [...connections.values()].reduce(
        (sum, { type, sizeBytes, objectCount }) => sum + billableBytes(type, sizeBytes, objectCount),
        0,
      );

      peak = Math.max(peak, total);
    }

    return peak;
  }

  private async reportUsage(now: Date) {
    const periods = new Map<string, { periodStart: Date; records: UnreportedUsage[] }>();

    for (const record of await this.usage.getUnreportedUsage()) {
      const noon = new Date(startOfUtcDay(record.day).getTime() + MS_PER_DAY / 2);
      const period =
        noon >= record.currentPeriodEnd
          ? undefined
          : noon >= record.currentPeriodStart
            ? { periodStart: record.currentPeriodStart }
            : await this.subscriptions.getStatementPeriod(record.billingSubscriptionId, noon);

      if (!period) {
        this.logger.warn(
          `Usage for subscription ${record.billingSubscriptionId} on ${record.day} waits until its billing period is known`,
        );

        continue;
      }

      const key = `${record.billingSubscriptionId}:${period.periodStart.toISOString()}`;
      const group = periods.get(key) ?? { periodStart: period.periodStart, records: [] };
      group.records.push(record);
      periods.set(key, group);
    }

    for (const { periodStart, records } of periods.values()) {
      const record = records.at(-1)!;
      const timestamp = new Date(startOfUtcDay(record.day).getTime() + MS_PER_DAY / 2);

      try {
        const periodUsage = await this.usage.getUsageRecords(
          record.billingSubscriptionId,
          firstUsageDayFrom(periodStart),
          addUtcDays(record.day, 1),
        );

        const carriedOver = await this.billing.getCarriedOver(record.billingSubscriptionId, periodStart);
        const total =
          chargedMegabyteMonths(
            periodUsage,
            env.BILLING_MINIMUM_MEGABYTE_MONTHS,
            env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE,
            record.unitAmountDecimal,
          ) + carriedOver.chargedMegabyteMonths;
        const ending = isEndingPeriod(periodStart, record);
        const due = isChargeDue(amountForMegabyteMonths(total, record.unitAmountDecimal), carriedOver.periods);

        await this.provider.reportUsage({
          providerCustomerId: record.providerCustomerId,
          key: `${record.billingSubscriptionId}:${record.day}`,
          megabyteMonths: ending || due ? total : 0,
          timestamp,
        });

        await this.usage.markUsageReported(
          records.map(({ id }) => id),
          now,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await this.usage.markUsageReportFailed(record.id, message);
        this.logger.error(
          `Usage for subscription ${record.billingSubscriptionId} on ${record.day} was not reported: ${message}`,
        );
      }
    }
  }

  private async reconcile(now: Date) {
    const since = new Date(now.getTime() - RECONCILE_DAYS * MS_PER_DAY);

    for (const subscription of await this.subscriptions.getSubscriptionsToReconcile(since)) {
      const about = `Billing reconciliation for customer ${subscription.billingCustomerId}, subscription ${subscription.id}`;

      try {
        const remote = await this.provider.getSubscription(subscription.providerSubscriptionId);

        if (!remote) {
          this.logger.error(`${about}: ${this.provider.name} has no such subscription, so it was left as it is`);
          continue;
        }

        const expectedStatus =
          remote.paymentFailing && subscription.inactiveReason === BillingInactiveReason.PaymentFailed
            ? BillingStatus.Inactive
            : remote.status;

        if (
          subscription.status !== expectedStatus ||
          subscription.inactiveReason !== remote.inactiveReason ||
          (subscription.paymentFailedAt !== null) !== remote.paymentFailing
        ) {
          this.logger.warn(
            `${about}: Subscription status differs from the provider (local ${subscription.status}, provider ${remote.status})`,
          );

          await this.billingSubscriptions.syncSubscription(subscription.providerSubscriptionId, 'daily reconciliation');
        }
      } catch (error) {
        this.logger.error(error, `Failed to reconcile subscription ${subscription.id}`);
      }
    }
  }
}
