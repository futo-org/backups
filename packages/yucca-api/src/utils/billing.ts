import { MS_PER_DAY } from '@common/server';
import { BILLING_REMINDER_DAYS, MB } from 'src/constants.js';
import { env } from 'src/env.js';
import { BillingInactiveReason, BillingRoute, BillingStatus } from 'src/schema/enum.js';
import { BillingSubscription } from 'src/types/billing.js';
import { amountForMegabyteMonths, chargedMegabyteMonths, pricePerMegabyteMonth } from 'src/utils/usageMath.js';

export const routeForCountry = (country: string): BillingRoute | null => {
  if (env.BILLING_SELF_MANAGED_COUNTRIES.includes(country)) {
    return BillingRoute.SelfManaged;
  }

  return env.BILLING_REFUSED_COUNTRIES.includes(country) ? null : BillingRoute.ProviderMerchant;
};

export const isOpen = (subscription?: BillingSubscription): subscription is BillingSubscription =>
  subscription !== undefined && subscription.endedAt === null;

export const isEndingPeriod = (
  periodStart: Date,
  subscription: Pick<BillingSubscription, 'currentPeriodStart' | 'cancelAt' | 'endedAt'>,
) =>
  periodStart.getTime() === subscription.currentPeriodStart.getTime() &&
  (subscription.cancelAt !== null || subscription.endedAt !== null);

export const isChargeDue = (amount: number, carriedPeriods: number) =>
  amount >= env.BILLING_MINIMUM_CHARGE || carriedPeriods >= env.BILLING_MAX_CARRIED_PERIODS;

export const isPaymentFailed = (subscription?: BillingSubscription) =>
  subscription?.status === BillingStatus.Inactive &&
  subscription.inactiveReason === BillingInactiveReason.PaymentFailed;

export const isBillingRequired = (now = new Date()) => env.BILLING_STARTS_AT !== null && env.BILLING_STARTS_AT <= now;

export const estimateMonthlyCost = (billableBytes: number, perTerabyteMonth: string) => {
  const unitAmountDecimal = pricePerMegabyteMonth(Number(perTerabyteMonth));
  const megabyteMonths = chargedMegabyteMonths(
    [{ megabyteMonths: Math.round(billableBytes / MB) }],
    env.BILLING_MINIMUM_MEGABYTE_MONTHS,
    env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE,
    unitAmountDecimal,
  );

  return amountForMegabyteMonths(megabyteMonths, unitAmountDecimal);
};

export const hasActiveSubscription = (subscription?: BillingSubscription) =>
  isOpen(subscription) && subscription.status === BillingStatus.Active;

export const isBackupAllowed = (subscription?: BillingSubscription) =>
  !isPaymentFailed(subscription) && (!isBillingRequired() || hasActiveSubscription(subscription));

export const dueBillingReminder = (startsAt: Date, noticedAt: Date, now: Date) =>
  now < startsAt
    ? BILLING_REMINDER_DAYS.toSorted((a, b) => a - b).find((days) => {
        const opensAt = startsAt.getTime() - days * MS_PER_DAY;

        return opensAt <= now.getTime() && opensAt > noticedAt.getTime();
      })
    : undefined;
