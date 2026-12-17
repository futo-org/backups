import type { BillingEntitlementDto } from '$lib/api/fetch-client';
import { formatUtcDate } from '$lib/utils/format';

export const describeFreeStorage = (endsAt: string | null) =>
  endsAt === null ? 'Free forever' : `Free until ${formatUtcDate(endsAt)}`;

export const entitlementStatus = (
  entitlement: Pick<BillingEntitlementDto, 'endsAt' | 'revokedAt'>,
  now = Date.now(),
) => {
  if (entitlement.revokedAt) {
    return { color: 'secondary', label: 'Revoked' } as const;
  }
  if (entitlement.endsAt && new Date(entitlement.endsAt).getTime() <= now) {
    return { color: 'secondary', label: 'Ended' } as const;
  }
  return { color: 'success', label: 'Active' } as const;
};
