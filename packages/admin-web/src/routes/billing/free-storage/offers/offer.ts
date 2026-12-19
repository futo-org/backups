import type { StorageOfferDto } from '$lib/api/fetch-client';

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

export const offerStatus = (offer: Pick<StorageOfferDto, 'closedAt' | 'endsAt'>, now = Date.now()) =>
  offer.closedAt ? 'Closed' : offer.endsAt && new Date(offer.endsAt).getTime() <= now ? 'Expired' : 'Open';

export const audience = ({ roleIds, discordUserIds }: StorageOfferDto) =>
  [
    roleIds.length > 0 && `${roleIds.length} ${roleIds.length === 1 ? 'role' : 'roles'}`,
    discordUserIds.length > 0 && `${discordUserIds.length} ${discordUserIds.length === 1 ? 'person' : 'people'}`,
  ]
    .filter(Boolean)
    .join(' or ');
