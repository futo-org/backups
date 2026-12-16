import type { AnnouncementDto } from '$lib/fetch-client';
import { getProvider } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import { createQuery } from '@tanstack/svelte-query';
import { SvelteSet } from 'svelte/reactivity';

export const announcementKeys = {
  all: ['announcements'] as const,
};

const DISMISSED_STORAGE_KEY = 'futo-backups.dismissed-announcements';
const REFRESH_INTERVAL_MS = 15 * 60_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

const storage = () =>
  globalThis.window === undefined ? undefined : globalThis.localStorage;

const readDismissed = (): string[] => {
  try {
    const parsed: unknown = JSON.parse(
      storage()?.getItem(DISMISSED_STORAGE_KEY) ?? '[]',
    );
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string')
      : [];
  } catch {
    return [];
  }
};

const writeDismissed = (ids: string[]) => {
  try {
    storage()?.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    return;
  }
};

const dismissed = new SvelteSet<string>(readDismissed());

const expiresAt = (announcement: AnnouncementDto) =>
  new Date(announcement.expiresAt).getTime();

export const visibleAnnouncements = (
  announcements: AnnouncementDto[],
  dismissedIds: ReadonlySet<string>,
  now: number,
) =>
  announcements.filter(
    (announcement) =>
      expiresAt(announcement) > now &&
      (!announcement.dismissable || !dismissedIds.has(announcement.id)),
  );

export const scheduleNextExpiry = (
  announcements: AnnouncementDto[],
  now: number,
  onExpire: () => void,
): (() => void) | undefined => {
  const upcoming = announcements
    .map((announcement) => expiresAt(announcement))
    .filter((time) => time > now);
  if (upcoming.length === 0) {
    return;
  }
  const timer = setTimeout(
    onExpire,
    Math.min(Math.min(...upcoming) - now, MAX_TIMER_DELAY_MS),
  );
  return () => clearTimeout(timer);
};

export const currentTime = (lastExpiry: number) =>
  Math.max(lastExpiry, Date.now());

export const useAnnouncements = () => {
  const query = createQuery(
    () => ({
      queryKey: announcementKeys.all,
      queryFn: () => getProvider().getAnnouncements(),
      refetchInterval: REFRESH_INTERVAL_MS,
      retry: false,
    }),
    () => queryClient,
  );

  let lastExpiry = $state(Date.now());

  $effect(() =>
    scheduleNextExpiry(
      query.data ?? [],
      currentTime(lastExpiry),
      () => (lastExpiry = Date.now()),
    ),
  );

  return {
    get visible() {
      return visibleAnnouncements(
        query.data ?? [],
        dismissed,
        currentTime(lastExpiry),
      );
    },
    dismiss(announcement: AnnouncementDto) {
      dismissed.add(announcement.id);
      const liveIds = new Set((query.data ?? []).map(({ id }) => id));
      writeDismissed([...dismissed].filter((id) => liveIds.has(id)));
    },
  };
};
