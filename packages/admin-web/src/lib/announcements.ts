import type { AdminAnnouncementDto, AnnouncementApp, AnnouncementSeverity } from '$lib/api/fetch-client';

export const severityOptions: { value: AnnouncementSeverity; label: string }[] = [
  { value: 'info', label: 'Info' },
  { value: 'success', label: 'Success' },
  { value: 'warning', label: 'Warning' },
  { value: 'danger', label: 'Danger' },
];

export const appOptions: { value: AnnouncementApp; label: string }[] = [
  { value: 'web', label: 'Web dashboard' },
  { value: 'immich', label: 'Immich plugin' },
  { value: 'standalone', label: 'Standalone container' },
  { value: 'macos', label: 'macOS app' },
  { value: 'windows', label: 'Windows app' },
];

export const isLive = (announcement: AdminAnnouncementDto, now = Date.now()) =>
  new Date(announcement.expiresAt).getTime() > now;

export const targetsUsers = (
  announcement: Pick<AdminAnnouncementDto, 'connectionTypes' | 'featureFlags' | 'testingGroupIds'>,
) =>
  announcement.connectionTypes.length > 0 ||
  announcement.featureFlags.length > 0 ||
  announcement.testingGroupIds.length > 0;

export const toDateTimeLocal = (value: Date) =>
  new Date(value.getTime() - value.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
