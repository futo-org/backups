import { env } from 'src/env.js';
import { BillingInactiveReason, BillingRoute, BillingStatus } from 'src/schema/enum.js';
import { BillingSubscription } from 'src/types/billing.js';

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

export const isPaymentFailed = (subscription?: BillingSubscription) =>
  subscription?.status === BillingStatus.Inactive &&
  subscription.inactiveReason === BillingInactiveReason.PaymentFailed;

export const isBillingRequired = () => env.BILLING_STARTS_AT !== null;

export const isBackupAllowed = (subscription?: BillingSubscription) =>
  !isPaymentFailed(subscription) && (!isBillingRequired() || subscription?.status === BillingStatus.Active);
