import type { BillingEntitlementDto, UserBillingEntitlementsDto } from '$lib/api/fetch-client';
import { formatUtcDate } from '$lib/utils/format';

export const storageAllowance = (freeGigabytes?: number | null) =>
  freeGigabytes === undefined || freeGigabytes === null ? 'Unlimited' : `${freeGigabytes.toLocaleString()} GB`;

export const describeFreeStorage = ({
  endsAt,
  freeGigabytes,
  requiresSubscription,
  keepMinimum,
}: NonNullable<UserBillingEntitlementsDto['current']>) => {
  const terms = keepMinimum
    ? 'extra at the base price'
    : requiresSubscription
      ? 'free with subscription'
      : 'free without subscription';
  return `${storageAllowance(freeGigabytes)} ${terms}${endsAt ? ` until ${formatUtcDate(endsAt)}` : ''}`;
};

export const entitlementStatus = (
  entitlement: Pick<BillingEntitlementDto, 'endsAt' | 'revokedAt' | 'requiresSubscription'>,
  familyMember = false,
  now = Date.now(),
) => {
  if (entitlement.revokedAt) {
    return { color: 'secondary', label: 'Revoked' } as const;
  }
  if (entitlement.endsAt && new Date(entitlement.endsAt).getTime() <= now) {
    return { color: 'secondary', label: 'Ended' } as const;
  }
  if (familyMember) {
    return { color: 'secondary', label: 'On hold' } as const;
  }
  return { color: 'success', label: entitlement.requiresSubscription ? 'Available' : 'Active' } as const;
};
