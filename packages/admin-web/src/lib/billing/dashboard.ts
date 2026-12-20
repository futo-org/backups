import type { BillingNoticeDto, BillingPeriodDto } from '$lib/api/fetch-client';
import type { Color } from '@immich/ui';

const MS_PER_DAY = 86_400_000;

export const noticeLabels: Record<BillingNoticeDto['kind'], string> = {
  credits_low: 'Storage credits running low',
  credits_exhausted: 'Storage credits exhausted',
  enabled: 'Billing is on',
  reminder: 'Reminder',
  payment_failed: 'Payment failed',
  allowance_exceeded: 'Allowance exceeded',
  payment_paused: 'Backups paused',
  cancellation_scheduled: 'Cancelled',
  cancellation_ended: 'Subscription ended',
};

type SubscriptionState = Pick<BillingPeriodDto, 'status' | 'inactiveReason'> & {
  paymentFailedAt?: string | null;
  endedAt?: string | null;
  cancelAt?: string | null;
};

export const subscriptionBadge = (subscription: SubscriptionState): { color: Color; label: string } => {
  if (subscription.endedAt) {
    return { color: 'secondary', label: 'Ended' };
  }
  if (subscription.status === 'inactive') {
    return subscription.inactiveReason === 'payment_failed'
      ? { color: 'danger', label: 'Paused' }
      : { color: 'secondary', label: 'Inactive' };
  }
  if (subscription.status === 'new') {
    return { color: 'info', label: 'Incomplete' };
  }
  if (subscription.paymentFailedAt) {
    return { color: 'warning', label: 'Past due' };
  }
  if (subscription.cancelAt) {
    return { color: 'warning', label: 'Cancelling' };
  }
  return { color: 'success', label: 'Active' };
};

export const daysSince = (value: string, now = Date.now()) =>
  Math.max(0, Math.floor((now - new Date(value).getTime()) / MS_PER_DAY));
