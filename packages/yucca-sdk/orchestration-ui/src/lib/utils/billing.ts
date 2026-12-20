import { BILLING_POLL_INTERVAL_MS } from '$lib/constants';
import type { BillingDto } from '$lib/fetch-client';

export type CheckoutState = 'pending' | 'complete' | null;

export const isStorageCovered = (
  billing: Pick<
    BillingDto,
    | 'entitlement'
    | 'storageCredits'
    | 'payer'
    | 'inactiveReason'
    | 'paymentFailedAt'
  >,
) =>
  (!!billing.entitlement && !billing.entitlement.overQuota) ||
  (!billing.payer &&
    !billing.paymentFailedAt &&
    billing.inactiveReason !== 'payment_failed' &&
    !!billing.storageCredits?.access);

export const isBillingOpen = (
  billing: Pick<BillingDto, 'status' | 'payer' | 'inactiveReason'>,
) =>
  billing.status === 'active' ||
  (!billing.payer && billing.inactiveReason === 'payment_failed');

export const isPaymentFailing = (
  billing: Pick<
    BillingDto,
    'status' | 'payer' | 'inactiveReason' | 'paymentFailedAt'
  >,
) =>
  !billing.payer &&
  ((billing.status === 'active' && billing.paymentFailedAt !== null) ||
    billing.inactiveReason === 'payment_failed');

export const checkoutState = (
  isAwaitingPayment: boolean,
  billing?: Pick<BillingDto, 'status'>,
): CheckoutState => {
  if (!isAwaitingPayment) {
    return null;
  }

  return billing?.status === 'active' ? 'complete' : 'pending';
};

export const pollUntilActive = (
  isAwaitingPayment: boolean,
  billing?: Pick<BillingDto, 'status'>,
) =>
  checkoutState(isAwaitingPayment, billing) === 'pending'
    ? BILLING_POLL_INTERVAL_MS
    : false;
