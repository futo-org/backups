import type { StorageOfferClaimsDto, StorageOfferCreateDto, StorageOfferDto } from '$lib/api/fetch-client';
import { isStorageUpgrade } from '@common/server';

export const discordIds = (input: string, kind: 'role' | 'user') => {
  const pattern = kind === 'role' ? /^<@&(\d+)>$/ : /^<@!?(\d+)>$/;
  const ids = [
    ...new Set(
      input
        .split(/[\s,]+/)
        .filter(Boolean)
        .map((value) => value.replace(pattern, '$1')),
    ),
  ];
  return ids.every((id) => /^[1-9]\d{16,19}$/.test(id)) && ids.length <= (kind === 'role' ? 250 : 1000) ? ids : null;
};

export const offerDate = (day: string, original?: string | null) =>
  day ? new Date(original?.slice(0, 10) === day ? original : day + 'T00:00:00.000Z') : null;

export const offerStatus = (
  offer: Pick<StorageOfferDto, 'closedAt' | 'endsAt' | 'creditExpiresAt'>,
  now = Date.now(),
) =>
  offer.closedAt
    ? 'Closed'
    : [offer.endsAt, offer.creditExpiresAt].some((value) => value && Date.parse(value) <= now)
      ? 'Expired'
      : 'Open';

export const audience = ({ roleIds, discordUserIds }: StorageOfferDto) =>
  [
    roleIds.length > 0 && `${roleIds.length} ${roleIds.length === 1 ? 'role' : 'roles'}`,
    discordUserIds.length > 0 && `${discordUserIds.length} ${discordUserIds.length === 1 ? 'person' : 'people'}`,
  ]
    .filter(Boolean)
    .join(' or ');

export const subscriptionLabel = (terms: {
  isCredit?: boolean;
  requiresSubscription: boolean | null;
  keepMinimum: boolean | null;
}) =>
  terms.isCredit
    ? 'One-time credits'
    : terms.keepMinimum
      ? 'Base price applies'
      : terms.requiresSubscription
        ? 'Free with subscription'
        : 'No subscription';

export const allowance = (value: number, isCredit = false) =>
  isCredit
    ? value.toLocaleString() + ' GB-months'
    : value % 1000 === 0
      ? (value / 1000).toLocaleString() + ' TB'
      : value.toLocaleString() + ' GB';

const utc = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const expiry = (endsAt: string | null) => (endsAt ? utc.format(new Date(endsAt)) : 'Never');

export const labels: Record<string, string> = {
  creditExpiresAt: 'Credit expiry',
  name: 'Offer name',
  freeGigabytes: 'Storage',
  requiresSubscription: 'Subscription',
  keepMinimum: 'Subscription',
  endsAt: 'Expiry',
  roleIds: 'Discord roles',
  discordUserIds: 'Discord users',
  emailTemplate: 'Claim email',
};

export function offerChanges(current: StorageOfferCreateDto | undefined, next: StorageOfferCreateDto) {
  const describe = (t: StorageOfferCreateDto) => ({
    'Offer name': t.name,
    Storage: allowance(t.freeGigabytes, t.isCredit),
    Subscription: subscriptionLabel(t),
    [t.isCredit ? 'Claims close (UTC)' : 'Expires (UTC)']: expiry(t.endsAt),
    ...(t.isCredit ? { 'Credits expire (UTC)': expiry(t.creditExpiresAt ?? null) } : {}),
    'Discord roles': t.roleIds.join(', ') || 'None',
    'Discord users': t.discordUserIds.join(', ') || 'None',
    'Claim email':
      t.emailTemplate === 'generic' ? 'Generic' : t.emailTemplate === 'thank_you' ? 'Thank you' : 'No email',
  });
  const before = current ? describe(current) : undefined;
  const after = describe(next);
  return (Object.keys(after) as (keyof typeof after)[])
    .filter((field) => before?.[field] !== after[field])
    .map((field) => ({ field, before: before?.[field], after: after[field] }));
}

export function upgradeSummary(claims: StorageOfferClaimsDto['claims'], next: StorageOfferCreateDto, now = Date.now()) {
  const skipped = { removed: 0, revoked: 0, expired: 0, 'with different terms': 0 };
  let eligible = 0;
  for (const claim of claims) {
    if (!claim.entitlementId || !claim.userId) {
      skipped.removed++;
    } else if (claim.revokedAt) {
      skipped.revoked++;
    } else if (claim.endsAt && Date.parse(claim.endsAt) <= now) {
      skipped.expired++;
    } else if (isStorageUpgrade(claim, next)) {
      eligible++;
    } else {
      skipped['with different terms']++;
    }
  }
  const groups = Object.entries(skipped)
    .filter(([, n]) => n > 0)
    .map(([reason, n]) => n + ' ' + reason);
  const count = claims.length - eligible;
  return {
    eligible,
    explanation: count
      ? 'Excludes ' + count + ' ' + (count === 1 ? 'claim' : 'claims') + ' (' + groups.join(', ') + ').'
      : '',
  };
}
