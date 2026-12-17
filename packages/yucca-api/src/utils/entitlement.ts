export type EntitlementGrant = {
  endsAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};

export type Entitlement = { endsAt: Date | null };

export const entitlementEnd = ({ endsAt, revokedAt }: EntitlementGrant) => {
  const ends = [endsAt, revokedAt].filter((date) => date !== null);

  return ends.length > 0 ? new Date(Math.min(...ends.map((date) => date.getTime()))) : null;
};

export const entitlementDuring = (grants: EntitlementGrant[], from: Date, until: Date): Entitlement | null => {
  let best: Entitlement | null = null;

  for (const grant of grants) {
    const endsAt = entitlementEnd(grant);
    const overlaps = grant.createdAt < until && (endsAt === null || endsAt > from);

    if (overlaps && (best === null || (best.endsAt !== null && (endsAt === null || endsAt > best.endsAt)))) {
      best = { endsAt };
    }
  }

  return best;
};

export const entitlementAt = (grants: EntitlementGrant[], at: Date) =>
  entitlementDuring(grants, at, new Date(at.getTime() + 1));
