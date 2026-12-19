export type EntitlementGrant = {
  endsAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  freeGigabytes: number | null;
  requiresSubscription: boolean;
  keepMinimum: boolean;
};

export type Entitlement = {
  endsAt: Date | null;
  freeGigabytes?: number;
  keepMinimum?: boolean;
  minimumWaivedGigabytes?: number;
  minimumWaivedUntil?: Date;
};
export type CurrentEntitlement = Entitlement & { overQuota?: boolean };

export type StorageAllowances = {
  withoutSubscription: CurrentEntitlement | null;
  subscriberOnly: CurrentEntitlement | null;
};

export const chargeableBytes = (bytes: number, entitlement: Entitlement | null | undefined) => {
  if (!entitlement) {
    return bytes;
  }

  return entitlement.freeGigabytes === undefined ? 0 : Math.max(0, bytes - entitlement.freeGigabytes * 1_000_000_000);
};

export const waivesMinimum = (bytes: number, grant: Entitlement | null | undefined) => {
  if (!grant?.keepMinimum) {
    return !!grant && chargeableBytes(bytes, grant) === 0;
  }

  return grant.minimumWaivedGigabytes !== undefined && bytes <= grant.minimumWaivedGigabytes * 1_000_000_000;
};

export const isCovered = (entitlement: CurrentEntitlement | null | undefined) =>
  !!entitlement && !entitlement.overQuota;

export const entitlementEnd = ({ endsAt, revokedAt }: EntitlementGrant) => {
  const ends = [endsAt, revokedAt].filter((date) => date !== null);

  return ends.length > 0 ? new Date(Math.min(...ends.map((date) => date.getTime()))) : null;
};

export const entitlementDuring = (grants: EntitlementGrant[], from: Date, until: Date): Entitlement | null => {
  let best: EntitlementGrant | null = null;
  let minimumWaivedGigabytes = 0;
  let minimumWaivedUntil: Date | null = null;

  for (const grant of grants) {
    const endsAt = entitlementEnd(grant);
    const overlaps = grant.createdAt < until && (endsAt === null || endsAt > from);

    if (!overlaps) {
      continue;
    }

    const size = grant.freeGigabytes ?? Infinity;
    if (
      !grant.keepMinimum &&
      (size > minimumWaivedGigabytes ||
        (size === minimumWaivedGigabytes && minimumWaivedUntil && (!endsAt || endsAt > minimumWaivedUntil)))
    ) {
      minimumWaivedGigabytes = size;
      minimumWaivedUntil = endsAt;
    }

    const bestSize = best?.freeGigabytes ?? Infinity;
    if (!best || size > bestSize) {
      best = grant;
    } else if (size === bestSize) {
      const bestEnd = entitlementEnd(best);
      const lastsLonger = bestEnd && (endsAt === null || endsAt > bestEnd);
      if (grant.keepMinimum === best.keepMinimum ? lastsLonger : !grant.keepMinimum) {
        best = grant;
      }
    }
  }

  if (!best) {
    return null;
  }

  const result: Entitlement = { endsAt: entitlementEnd(best) };
  if (best.freeGigabytes !== null) {
    result.freeGigabytes = best.freeGigabytes;
  }
  if (best.keepMinimum) {
    result.keepMinimum = true;
    if (minimumWaivedGigabytes > 0) {
      result.minimumWaivedGigabytes = minimumWaivedGigabytes;
      if (minimumWaivedUntil) {
        result.minimumWaivedUntil = minimumWaivedUntil;
      }
    }
  }
  return result;
};

export const entitlementAt = (grants: EntitlementGrant[], at: Date) =>
  entitlementDuring(grants, at, new Date(at.getTime() + 1));

const size = (grant: Entitlement | null) => (grant ? (grant.freeGigabytes ?? Infinity) : 0);

export const allowancesAt = (grants: EntitlementGrant[], at: Date): StorageAllowances => {
  const withoutSubscription = entitlementAt(
    grants.filter((grant) => !grant.requiresSubscription),
    at,
  );
  const subscriberOnly = entitlementAt(grants, at);

  return {
    withoutSubscription,
    subscriberOnly: size(subscriberOnly) > size(withoutSubscription) ? subscriberOnly : null,
  };
};
