import type { EmailAudienceDto } from '$lib/api/fetch-client';

export type ConnectionType = NonNullable<EmailAudienceDto['connectionTypes']>[number];

export const connectionTypes: ConnectionType[] = ['immich', 'standalone', 'restic', 'macos', 'windows', 'linux'];

export type Audience = Required<EmailAudienceDto>;

export const emptyAudience = (): Audience => ({
  allUsers: false,
  includeDisabled: false,
  userIds: [],
  emails: [],
  featureFlags: [],
  connectionTypes: [],
  allowlistPending: false,
});

export const parseEmails = (raw: string) => [
  ...new Set(
    raw
      .split(/[\s,;]+/)
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  ),
];

export const isValidEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

export const isAudienceEmpty = (audience: Audience) =>
  !audience.allUsers &&
  !audience.allowlistPending &&
  audience.userIds.length === 0 &&
  audience.emails.length === 0 &&
  audience.featureFlags.length === 0 &&
  audience.connectionTypes.length === 0;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

export const describeAudience = (audience: Audience): string[] => {
  const disabled = audience.includeDisabled ? ' (incl. disabled)' : '';
  return [
    ...(audience.allUsers ? [`All users${disabled}`] : []),
    ...audience.featureFlags.map((flag) => `Flag ${flag} on${disabled}`),
    ...(audience.connectionTypes.length > 0
      ? [`Users with ${audience.connectionTypes.join(' / ')} connections${disabled}`]
      : []),
    ...(audience.allowlistPending ? ['Allowlist entries not yet signed up'] : []),
    ...(audience.userIds.length > 0 ? [plural(audience.userIds.length, 'picked user')] : []),
    ...(audience.emails.length > 0
      ? [`${audience.emails.length} address${audience.emails.length === 1 ? '' : 'es'}`]
      : []),
  ];
};
