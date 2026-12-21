import { FAMILY_REJOIN_WAIT_DAYS, FeatureFlags } from '@common/server';
import { LoggerRepository } from '@common/server/otel';
import { ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { BILLING_GRACE_PERIOD_DAYS, BILLING_RETENTION_DAYS, MB } from 'src/constants.js';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { BillingDto, BillingPricingDto, BillingUsageDto } from 'src/dto/billing.dto.js';
import { env } from 'src/env.js';
import { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import { BillingCustomerRepository } from 'src/repositories/billingCustomer.repository.js';
import { BillingEntitlementRepository } from 'src/repositories/billingEntitlement.repository.js';
import { BillingProviderRepository, ProviderCurrentPrice } from 'src/repositories/billingProvider.repository.js';
import { BillingSubscriptionRepository } from 'src/repositories/billingSubscription.repository.js';
import { BillingUsageRepository } from 'src/repositories/billingUsage.repository.js';
import { StorageCreditRepository } from 'src/repositories/storageCredit.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { BillingSubscription, CarriedOver, StatementPeriod, UsageRecord } from 'src/types/billing.js';
import {
  hasActiveSubscription,
  isBackupAllowed,
  isBillingRequired,
  isChargeDue,
  isEndingPeriod,
  isOpen,
  isPaymentFailed,
} from 'src/utils/billing.js';
import { allowancesAt, chargeableBytes, isCovered, StorageAllowances } from 'src/utils/entitlement.js';
import {
  addUtcDays,
  amountForMegabyteMonths,
  billedMegabyteMonths,
  chargedMegabyteMonths,
  firstUsageDayFrom,
  startOfUtcDay,
  toUtcDay,
} from 'src/utils/usageMath.js';

const PRICING_CACHE_MS = 5 * 60 * 1000;

@Injectable()
export class BillingService {
  private pricing?: { readAt: number; pricing: Promise<BillingPricingDto> };

  constructor(
    private readonly billingAccounts: BillingAccountRepository,
    private readonly customers: BillingCustomerRepository,
    private readonly subscriptions: BillingSubscriptionRepository,
    private readonly usage: BillingUsageRepository,
    private readonly provider: BillingProviderRepository,
    private readonly users: UserRepository,
    private readonly entitlements: BillingEntitlementRepository,
    private readonly credits: StorageCreditRepository,
    private readonly logger: LoggerRepository,
  ) {}

  ensureEnabled() {
    if (!this.provider.isEnabled()) {
      throw new ServiceUnavailableException('Billing is not enabled');
    }
  }

  getPricing(): Promise<BillingPricingDto> {
    const now = Date.now();
    if (!this.pricing || now - this.pricing.readAt >= PRICING_CACHE_MS) {
      this.pricing = { readAt: now, pricing: this.readPricing() };
    }

    return this.pricing.pricing;
  }

  private async readPricing(): Promise<BillingPricingDto> {
    let price: ProviderCurrentPrice | undefined;

    if (this.provider.isEnabled()) {
      try {
        price = await this.provider.getCurrentPrice();
      } catch (error) {
        this.pricing = undefined;
        this.logger.error(error, 'Pricing shows no price until the current price can be read');
      }
    }

    return {
      pricePerTerabyteMonth: price?.perTerabyteMonth ?? null,
      currency: price?.currency ?? null,
      minimumMegabyteMonths: env.BILLING_MINIMUM_MEGABYTE_MONTHS,
      minimumMegabyteMonthsCharge: price ? env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE : null,
      startsAt: env.BILLING_STARTS_AT,
    };
  }

  async getStatus(userId: string): Promise<BillingDto> {
    const customer = await this.customers.getCustomerByUser(userId);
    const subscription = customer ? await this.subscriptions.getLatestSubscription(customer.id) : undefined;
    const statements = customer ? await this.subscriptions.getStatements(customer.id) : [];
    const statementBreakdowns = await this.estimateStatements(statements);
    const estimate =
      subscription && isOpen(subscription)
        ? await this.estimate(subscription.id, subscription.currentPeriodStart, subscription.currentPeriodEnd)
        : undefined;
    const payerId = await this.getPayerId(userId);
    const payer = payerId === userId ? undefined : await this.users.getById(payerId);
    const activeBackups = payerId === userId ? await this.billingAccounts.countBackups(userId) : 0;
    const billableBytes = payerId === userId ? await this.billingAccounts.sumBillableBytes(userId) : 0;
    const payerSubscription = payer ? await this.subscriptions.getLatestSubscriptionByUser(payerId) : subscription;
    const { withoutSubscription: entitlement, subscriberOnly } = await this.getUserAllowances(
      payerId,
      payerId === userId ? billableBytes : undefined,
    );
    const storageCredits = payer
      ? await this.credits.balances(userId, new Date())
      : await this.getCreditBalance(userId, new Date(), billableBytes);
    const creditAccess =
      !isPaymentFailed(payerSubscription) && (payer ? await this.hasCreditAccess(payerId) : storageCredits?.access);
    let price: ProviderCurrentPrice | undefined;

    if (this.provider.isEnabled()) {
      try {
        price = await this.provider.getCurrentPrice(isOpen(subscription) ? subscription.providerPriceId : undefined);
      } catch (error) {
        this.logger.error(error, 'Billing shows no price until the current price can be read');
      }
    }

    return {
      enabled: this.provider.isEnabled(),
      required: isBillingRequired(),
      startsAt: env.BILLING_STARTS_AT,
      started: env.BILLING_STARTS_AT !== null && env.BILLING_STARTS_AT <= new Date(),
      pricePerTerabyteMonth: price?.perTerabyteMonth ?? null,
      currency: price?.currency ?? null,
      minimumCharge: price ? env.BILLING_MINIMUM_CHARGE : null,
      minimumMegabyteMonths: env.BILLING_MINIMUM_MEGABYTE_MONTHS,
      minimumMegabyteMonthsCharge: price ? env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE : null,
      gracePeriodDays: BILLING_GRACE_PERIOD_DAYS,
      retentionDays: BILLING_RETENTION_DAYS,
      rejoinWaitDays: FAMILY_REJOIN_WAIT_DAYS,
      status: subscription?.status ?? null,
      route: subscription?.route ?? null,
      currentPeriodStart: subscription?.currentPeriodStart ?? null,
      currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
      cancelAt: subscription?.cancelAt ?? null,
      inactiveReason: subscription?.inactiveReason ?? null,
      paymentFailedAt: subscription?.paymentFailedAt ?? null,
      estimate:
        subscription && estimate
          ? {
              megabyteMonths: estimate.megabyteMonths,
              carriedOverMegabyteMonths: estimate.carriedOverMegabyteMonths,
              amount: estimate.amount,
              currency: subscription.currency,
            }
          : null,
      statements: statementBreakdowns.map(({ statement, breakdown }) => {
        const { id, status, periodStart, periodEnd, currency, documentUrl } = statement;
        const period = { id, status, periodStart, periodEnd, currency, documentUrl };

        const charged =
          status === 'draft'
            ? isChargeDue(breakdown.amount, breakdown.carriedOverPeriods) || isEndingPeriod(periodStart, statement)
            : statement.total > 0;
        const usage = {
          megabyteMonths: breakdown.megabyteMonths,
          carriedOverMegabyteMonths: charged ? breakdown.carriedOverMegabyteMonths : 0,
          carriedForward: !charged && breakdown.megabyteMonths > 0,
        };

        if (status !== 'draft') {
          const { subtotal, tax, total } = statement;

          return { ...period, ...usage, subtotal, tax, total };
        }

        const total = charged ? breakdown.amount : 0;

        return { ...period, ...usage, subtotal: total, tax: 0, total };
      }),
      storageCredits,
      activeBackups,
      billableBytes,
      payer: payer
        ? {
            name: payer.name,
            backupsAllowed: !!creditAccess || isCovered(entitlement) || isBackupAllowed(payerSubscription),
          }
        : null,
      coveredUntil:
        payerId === userId && !creditAccess && !isCovered(entitlement) && !isBackupAllowed(subscription)
          ? await this.getFamilyCoverEnd(userId)
          : null,
      // Older apps treat any non-null entitlement as full coverage.
      entitlement: isCovered(entitlement) ? entitlement : null,
      storageAllowance: entitlement?.freeGigabytes === undefined ? undefined : entitlement,
      subscriptionEntitlement: subscriberOnly
        ? { ...subscriberOnly, active: hasActiveSubscription(payerSubscription) }
        : undefined,
    };
  }

  async getUsage(userId: string): Promise<BillingUsageDto> {
    const customer = await this.customers.getCustomerByUser(userId);

    if (!customer) {
      return { periods: [] };
    }

    const subscription = await this.subscriptions.getLatestSubscription(customer.id);
    const statements = await this.subscriptions.getStatements(customer.id);
    const billed = [
      ...(subscription
        ? [
            {
              billingSubscriptionId: subscription.id,
              periodStart: subscription.currentPeriodStart,
              periodEnd: subscription.currentPeriodEnd,
            },
          ]
        : []),
      ...statements,
    ];

    const unique = new Map(
      billed.toReversed().map((period) => [`${period.billingSubscriptionId} ${period.periodStart.getTime()}`, period]),
    );

    const periods = await Promise.all(
      [...unique.values()].map(async ({ billingSubscriptionId, periodStart, periodEnd }) => {
        const usage = await this.usage.getUsageRecords(
          billingSubscriptionId,
          firstUsageDayFrom(periodStart),
          firstUsageDayFrom(periodEnd),
        );

        return { periodStart, periodEnd, usage: usage.map(({ day, megabyteMonths }) => ({ day, megabyteMonths })) };
      }),
    );

    return {
      periods: periods
        .filter(({ usage }) => usage.length > 0)
        .toSorted((a, b) => b.periodStart.getTime() - a.periodStart.getTime()),
    };
  }

  async estimate(billingSubscriptionId: string, periodStart: Date, periodEnd: Date) {
    const usage = await this.usage.getUsageRecords(
      billingSubscriptionId,
      firstUsageDayFrom(periodStart),
      firstUsageDayFrom(periodEnd),
    );

    const carriedOver = await this.getCarriedOver(billingSubscriptionId, periodStart);

    return this.price(usage, carriedOver);
  }

  private async estimateStatements<T extends StatementPeriod & { id: string; billingSubscriptionId: string }>(
    statements: T[],
  ) {
    const usage = new Map(
      await Promise.all(
        statements.map(
          async (statement) =>
            [
              statement.id,
              await this.usage.getUsageRecords(
                statement.billingSubscriptionId,
                firstUsageDayFrom(statement.periodStart),
                firstUsageDayFrom(statement.periodEnd),
              ),
            ] as const,
        ),
      ),
    );
    const breakdowns = new Map<string, ReturnType<BillingService['price']>>();

    for (const billingSubscriptionId of new Set(statements.map((statement) => statement.billingSubscriptionId))) {
      const ordered = statements
        .filter((statement) => statement.billingSubscriptionId === billingSubscriptionId)
        .toSorted((a, b) => a.periodStart.getTime() - b.periodStart.getTime());
      let carriedOver: CarriedOver = { megabyteMonths: 0, chargedMegabyteMonths: 0, periods: 0 };
      let counted = 0;

      for (const statement of ordered) {
        while (counted < ordered.length && ordered[counted].periodEnd <= statement.periodStart) {
          carriedOver = this.carry(carriedOver, ordered[counted], usage.get(ordered[counted].id) ?? []);
          counted++;
        }

        breakdowns.set(statement.id, this.price(usage.get(statement.id) ?? [], carriedOver));
      }
    }

    return statements.map((statement) => ({ statement, breakdown: breakdowns.get(statement.id)! }));
  }

  async getCarriedOver(billingSubscriptionId: string, periodStart: Date) {
    const statements = await this.subscriptions.getStatementPeriodsBefore(billingSubscriptionId, periodStart);
    let carriedOver: CarriedOver = { megabyteMonths: 0, chargedMegabyteMonths: 0, periods: 0 };

    for (const statement of statements) {
      const usage = await this.usage.getUsageRecords(
        billingSubscriptionId,
        firstUsageDayFrom(statement.periodStart),
        firstUsageDayFrom(statement.periodEnd),
      );

      carriedOver = this.carry(carriedOver, statement, usage);
    }

    return carriedOver;
  }

  private price(usage: UsageRecord[], carriedOver: CarriedOver) {
    const megabyteMonths = billedMegabyteMonths(usage, env.BILLING_MINIMUM_MEGABYTE_MONTHS);
    const unitAmountDecimal = usage.at(-1)?.unitAmountDecimal ?? carriedOver.unitAmountDecimal;
    const chargedTotal = this.charged(usage, unitAmountDecimal) + carriedOver.chargedMegabyteMonths;
    const amount = unitAmountDecimal ? amountForMegabyteMonths(chargedTotal, unitAmountDecimal) : 0;

    return {
      megabyteMonths,
      carriedOverMegabyteMonths: carriedOver.megabyteMonths,
      carriedOverPeriods: carriedOver.periods,
      carriedOverAmount: unitAmountDecimal
        ? amountForMegabyteMonths(carriedOver.chargedMegabyteMonths, unitAmountDecimal)
        : 0,
      chargedMegabyteMonths: chargedTotal,
      amount,
    };
  }

  private carry(carriedOver: CarriedOver, statement: StatementPeriod, usage: UsageRecord[]): CarriedOver {
    const price = usage.at(-1);
    const unitAmountDecimal = price?.unitAmountDecimal ?? carriedOver.unitAmountDecimal;
    const megabyteMonths =
      carriedOver.megabyteMonths + billedMegabyteMonths(usage, env.BILLING_MINIMUM_MEGABYTE_MONTHS);
    const chargedTotal = carriedOver.chargedMegabyteMonths + this.charged(usage, unitAmountDecimal);
    const charged =
      statement.status === 'draft'
        ? price !== undefined &&
          isChargeDue(amountForMegabyteMonths(chargedTotal, price.unitAmountDecimal), carriedOver.periods)
        : statement.total > 0;

    if (charged || chargedTotal === 0) {
      return { megabyteMonths: 0, chargedMegabyteMonths: 0, periods: 0, unitAmountDecimal };
    }

    return { megabyteMonths, chargedMegabyteMonths: chargedTotal, periods: carriedOver.periods + 1, unitAmountDecimal };
  }

  private charged(usage: UsageRecord[], unitAmountDecimal: string | undefined) {
    return chargedMegabyteMonths(
      usage,
      env.BILLING_MINIMUM_MEGABYTE_MONTHS,
      env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE,
      unitAmountDecimal,
    );
  }

  async reportFinalUsage(subscription: BillingSubscription, endedAt: Date) {
    const endDay = firstUsageDayFrom(endedAt);
    const lastDay = addUtcDays(endDay, -1);
    const lastDayRecorded = await this.usage.getUsageRecords(subscription.id, lastDay, endDay);

    if (lastDay >= firstUsageDayFrom(subscription.currentPeriodStart) && lastDayRecorded.length === 0) {
      return;
    }

    const estimate = await this.estimate(
      subscription.id,
      subscription.currentPeriodStart,
      subscription.currentPeriodEnd,
    );

    const customer = await this.customers.getCustomer(subscription.billingCustomerId);
    await this.provider.reportUsage({
      providerCustomerId: customer.providerCustomerId,
      key: `${subscription.id}:final:${subscription.currentPeriodStart.toISOString()}`,
      megabyteMonths: estimate.chargedMegabyteMonths,
      timestamp: new Date(endedAt.getTime() - 1000),
    });
  }

  async getEntitlement(userId: string) {
    const { withoutSubscription, subscriberOnly } = await this.getUserAllowances(userId);
    if (subscriberOnly) {
      const subscription = await this.subscriptions.getLatestSubscriptionByUser(userId);
      if (hasActiveSubscription(subscription)) {
        return { ...subscriberOnly, requiresSubscription: true };
      }
    }

    return withoutSubscription;
  }

  private async getUserAllowances(userId: string, billableBytes?: number) {
    const knownUsage = billableBytes === undefined ? undefined : new Map([[userId, billableBytes]]);
    const current = await this.getCurrentEntitlements([userId], new Date(), knownUsage);

    return current.get(userId) ?? { withoutSubscription: null, subscriberOnly: null };
  }

  async getCurrentEntitlements(userIds: string[], now: Date, knownUsage = new Map<string, number>()) {
    const grants = await this.entitlements.getGrants(userIds);
    const current = new Map<string, StorageAllowances>();
    const limited: string[] = [];

    for (const [id, rules] of grants) {
      const allowances = allowancesAt(rules, now);
      if (allowances.withoutSubscription || allowances.subscriberOnly) {
        current.set(id, allowances);
        if (!knownUsage.has(id) && Object.values(allowances).some((grant) => grant?.freeGigabytes !== undefined)) {
          limited.push(id);
        }
      }
    }

    const usage = await this.billingAccounts.sumBillableBytesByOwner(limited);
    for (const [id, allowances] of current) {
      for (const grant of Object.values(allowances)) {
        if (grant?.freeGigabytes !== undefined) {
          const includedBytes = grant.keepMinimum ? env.BILLING_MINIMUM_MEGABYTE_MONTHS * MB : 0;
          grant.overQuota = chargeableBytes(knownUsage.get(id) ?? usage.get(id) ?? 0, grant) > includedBytes;
        }
      }
    }

    return current;
  }

  getCreditBalance(userId: string, now: Date, knownBytes?: number) {
    return this.credits.balances(userId, now, async () => {
      // The meter includes everyone who shared the account at any point today, including departures.
      const today = toUtcDay(now);
      const family = await this.usage.getFamilyUserIdsDuring(
        userId,
        startOfUtcDay(today),
        startOfUtcDay(addUtcDays(today, 1)),
      );
      const bytes =
        family.length === 1 && knownBytes !== undefined
          ? knownBytes
          : await this.billingAccounts.sumBillableBytesForUsers(family);
      const grants = await this.getCurrentEntitlements([userId], now, new Map([[userId, bytes]]));
      return chargeableBytes(bytes, grants.get(userId)?.withoutSubscription);
    });
  }

  async hasCreditAccess(userId: string, now = new Date()) {
    const balance = await this.getCreditBalance(userId, now);
    return balance?.access ?? false;
  }

  async getPayerId(userId: string) {
    const membership = await this.billingAccounts.getMembership(userId);

    return membership?.ownerId ?? userId;
  }

  async ensureBackupAllowed({ id: userId, features }: AuthDto) {
    if (features[FeatureFlags.billing.key] !== true) {
      return;
    }

    const payerId = await this.getPayerId(userId);
    const subscription = await this.subscriptions.getLatestSubscriptionByUser(payerId);

    if (isBackupAllowed(subscription)) {
      return;
    }
    const credits = await this.getCreditBalance(payerId, new Date());
    if (!isPaymentFailed(subscription) && credits?.access) {
      return;
    }

    const { withoutSubscription: entitlement } = await this.getUserAllowances(payerId);
    if (isCovered(entitlement)) {
      return;
    }

    const coveredUntil = await this.getFamilyCoverEnd(userId);

    if (coveredUntil) {
      return;
    }

    if (credits && !isPaymentFailed(subscription)) {
      throw new ForbiddenException(
        payerId === userId
          ? 'Your storage credits cannot cover this period. Add credits or subscribe to resume backups and restores.'
          : 'Your family needs more credits or a subscription. Ask the family owner to review billing.',
      );
    }
    if (entitlement?.overQuota && !isPaymentFailed(subscription)) {
      throw new ForbiddenException(
        payerId === userId
          ? 'Your storage exceeds your free allowance. Subscribe on the billing page to resume backups and restores.'
          : "Your family exceeds its free storage allowance. Ask your family's owner to subscribe to resume backups and restores.",
      );
    }

    if (payerId !== userId) {
      throw new ForbiddenException(
        isPaymentFailed(subscription)
          ? "Your family's account is inactive because a payment failed. Ask your family's owner to update their payment details to resume backups and restores."
          : "Ask your family's owner to subscribe on the billing page to start backing up.",
      );
    }

    throw new ForbiddenException(
      isPaymentFailed(subscription)
        ? `This account is inactive because a payment failed. Update your payment details at ${env.BILLING_RETURN_URL} to resume backups and restores.`
        : 'Subscribe on the billing page to start backing up.',
    );
  }

  private async getFamilyCoverEnd(userId: string) {
    const today = toUtcDay(new Date());
    const dayStart = startOfUtcDay(today);
    const dayEnd = startOfUtcDay(addUtcDays(today, 1));
    const ownersLeftToday = await this.billingAccounts.getOwnersLeftSince(userId, dayStart);

    for (const ownerId of ownersLeftToday) {
      const ownerSubscription = await this.subscriptions.getLatestSubscriptionByUser(ownerId);

      if (
        isBackupAllowed(ownerSubscription) ||
        (!isPaymentFailed(ownerSubscription) && (await this.hasCreditAccess(ownerId)))
      ) {
        return dayEnd;
      }

      const { withoutSubscription } = await this.getUserAllowances(ownerId);
      if (!isCovered(withoutSubscription)) {
        continue;
      }
      if (withoutSubscription?.freeGigabytes !== undefined) {
        const family = await this.usage.getFamilyUserIdsDuring(ownerId, dayStart, dayEnd);
        const total = await this.billingAccounts.sumBillableBytesForUsers(family);
        if (chargeableBytes(total, withoutSubscription) > 0) {
          continue;
        }
      }
      return dayEnd;
    }

    return null;
  }
}
