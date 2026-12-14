import { FAMILY_REJOIN_WAIT_DAYS, FeatureFlags } from '@common/server';
import { ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { BILLING_GRACE_PERIOD_DAYS, BILLING_RETENTION_DAYS } from 'src/constants.js';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { BillingDto, BillingUsageDto } from 'src/dto/billing.dto.js';
import { env } from 'src/env.js';
import { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import { BillingCustomerRepository } from 'src/repositories/billingCustomer.repository.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { BillingSubscriptionRepository } from 'src/repositories/billingSubscription.repository.js';
import { BillingUsageRepository } from 'src/repositories/billingUsage.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { BillingSubscription } from 'src/types/billing.js';
import { isBackupAllowed, isBillingRequired, isOpen, isPaymentFailed } from 'src/utils/billing.js';
import {
  addUtcDays,
  amountForMegabyteMonths,
  billedMegabyteMonths,
  firstUsageDayFrom,
  startOfUtcDay,
  toUtcDay,
} from 'src/utils/usageMath.js';

@Injectable()
export class BillingService {
  constructor(
    private readonly billingAccounts: BillingAccountRepository,
    private readonly customers: BillingCustomerRepository,
    private readonly subscriptions: BillingSubscriptionRepository,
    private readonly usage: BillingUsageRepository,
    private readonly provider: BillingProviderRepository,
    private readonly users: UserRepository,
  ) {}

  ensureEnabled() {
    if (!this.provider.isEnabled()) {
      throw new ServiceUnavailableException('Billing is not enabled');
    }
  }

  async getStatus(userId: string): Promise<BillingDto> {
    const customer = await this.customers.getCustomerByUser(userId);
    const subscription = customer ? await this.subscriptions.getLatestSubscription(customer.id) : undefined;
    const statements = customer ? await this.subscriptions.getStatements(customer.id) : [];
    const estimate =
      subscription && isOpen(subscription)
        ? await this.estimate(subscription.id, subscription.currentPeriodStart, subscription.currentPeriodEnd)
        : undefined;
    const payerId = await this.getPayerId(userId);
    const payer = payerId === userId ? undefined : await this.users.getById(payerId);
    const activeBackups = payerId === userId ? await this.billingAccounts.countBackups(userId) : 0;
    const payerSubscription = payer ? await this.subscriptions.getLatestSubscriptionByUser(payerId) : undefined;

    return {
      enabled: this.provider.isEnabled(),
      required: isBillingRequired(),
      startsAt: env.BILLING_STARTS_AT,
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
      estimate: subscription && estimate ? { ...estimate, currency: subscription.currency } : null,
      statements: await Promise.all(
        statements.map(async (statement) => {
          const { id, status, periodStart, periodEnd, currency, documentUrl } = statement;
          const period = { id, status, periodStart, periodEnd, currency, documentUrl };

          const breakdown = await this.estimate(statement.billingSubscriptionId, periodStart, periodEnd);
          const charged = status === 'draft' ? breakdown.amount >= env.BILLING_MINIMUM_CHARGE : statement.total > 0;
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
      ),
      activeBackups,
      payer: payer ? { name: payer.name, backupsAllowed: isBackupAllowed(payerSubscription) } : null,
      coveredUntil: payerId === userId && !isBackupAllowed(subscription) ? await this.getFamilyCoverEnd(userId) : null,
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

  private async estimate(billingSubscriptionId: string, periodStart: Date, periodEnd: Date) {
    const usage = await this.usage.getUsageRecords(
      billingSubscriptionId,
      firstUsageDayFrom(periodStart),
      firstUsageDayFrom(periodEnd),
    );

    const megabyteMonths = billedMegabyteMonths(usage, env.BILLING_MINIMUM_MEGABYTE_MONTHS);
    const carriedOver = await this.getCarriedOver(billingSubscriptionId, periodStart);
    const unitAmountDecimal = usage.at(-1)?.unitAmountDecimal ?? carriedOver.unitAmountDecimal;
    const amount = unitAmountDecimal
      ? amountForMegabyteMonths(megabyteMonths + carriedOver.megabyteMonths, unitAmountDecimal)
      : 0;

    return { megabyteMonths, carriedOverMegabyteMonths: carriedOver.megabyteMonths, amount };
  }

  async getCarriedOver(billingSubscriptionId: string, periodStart: Date) {
    const statements = await this.subscriptions.getStatementPeriodsBefore(billingSubscriptionId, periodStart);
    let carriedOver = 0;
    let unitAmountDecimal: string | undefined;

    for (const statement of statements) {
      const usage = await this.usage.getUsageRecords(
        billingSubscriptionId,
        firstUsageDayFrom(statement.periodStart),
        firstUsageDayFrom(statement.periodEnd),
      );

      carriedOver += billedMegabyteMonths(usage, env.BILLING_MINIMUM_MEGABYTE_MONTHS);
      const price = usage.at(-1);
      unitAmountDecimal = price?.unitAmountDecimal ?? unitAmountDecimal;

      const charged =
        statement.status === 'draft'
          ? price !== undefined &&
            amountForMegabyteMonths(carriedOver, price.unitAmountDecimal) >= env.BILLING_MINIMUM_CHARGE
          : statement.total > 0;

      if (charged) {
        carriedOver = 0;
      }
    }

    return { megabyteMonths: carriedOver, unitAmountDecimal };
  }

  async reportFinalUsage(subscription: BillingSubscription, endedAt: Date) {
    const endDay = firstUsageDayFrom(endedAt);
    const lastDay = addUtcDays(endDay, -1);
    const lastDayRecorded = await this.usage.getUsageRecords(subscription.id, lastDay, endDay);

    if (lastDay >= firstUsageDayFrom(subscription.currentPeriodStart) && lastDayRecorded.length === 0) {
      return;
    }

    const { megabyteMonths, carriedOverMegabyteMonths } = await this.estimate(
      subscription.id,
      subscription.currentPeriodStart,
      subscription.currentPeriodEnd,
    );

    const customer = await this.customers.getCustomer(subscription.billingCustomerId);
    await this.provider.reportUsage({
      providerCustomerId: customer.providerCustomerId,
      key: `${subscription.id}:final:${subscription.currentPeriodStart.toISOString()}`,
      megabyteMonths: megabyteMonths + carriedOverMegabyteMonths,
      timestamp: new Date(endedAt.getTime() - 1000),
    });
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

    const coveredUntil = await this.getFamilyCoverEnd(userId);

    if (coveredUntil) {
      return;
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
    const ownersLeftToday = await this.billingAccounts.getOwnersLeftSince(userId, startOfUtcDay(today));

    for (const ownerId of ownersLeftToday) {
      const ownerSubscription = await this.subscriptions.getLatestSubscriptionByUser(ownerId);

      if (isBackupAllowed(ownerSubscription)) {
        return startOfUtcDay(addUtcDays(today, 1));
      }
    }

    return null;
  }
}
