import type { AnnouncementDto } from '$lib/fetch-client';
import {
  currentTime,
  scheduleNextExpiry,
  visibleAnnouncements,
} from '$lib/services/announcement.service.svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

const now = Date.parse('2026-12-16T12:00:00.000Z');

const announcement = (
  id: string,
  dismissable: boolean,
  expiresAt = '2030-01-01T00:00:00.000Z',
): AnnouncementDto => ({
  id,
  title: id,
  body: '',
  severity: 'info',
  dismissable,
  link: null,
  expiresAt,
});

describe('visibleAnnouncements', () => {
  it('hides dismissed announcements', () => {
    const items = [announcement('a', true), announcement('b', true)];

    expect(
      visibleAnnouncements(items, new Set(['a']), now).map(({ id }) => id),
    ).toEqual(['b']);
  });

  it('keeps an announcement that can no longer be dismissed', () => {
    const items = [announcement('a', false)];

    expect(
      visibleAnnouncements(items, new Set(['a']), now).map(({ id }) => id),
    ).toEqual(['a']);
  });

  it('hides announcements past their expiry', () => {
    const items = [
      announcement('over', true, '2026-12-16T11:59:59.000Z'),
      announcement('live', true, '2026-12-16T12:00:01.000Z'),
    ];

    expect(
      visibleAnnouncements(items, new Set(), now).map(({ id }) => id),
    ).toEqual(['live']);
  });
});

describe('scheduleNextExpiry', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fires at the earliest upcoming expiry without a refresh', () => {
    vi.useFakeTimers({ now });
    const onExpire = vi.fn();
    const items = [
      announcement('later', true, '2026-12-16T12:10:00.000Z'),
      announcement('soon', true, '2026-12-16T12:05:00.000Z'),
    ];

    scheduleNextExpiry(items, now, onExpire);
    vi.advanceTimersByTime(5 * 60_000 - 1);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(onExpire).toHaveBeenCalledOnce();
    expect(
      visibleAnnouncements(items, new Set(), Date.now()).map(({ id }) => id),
    ).toEqual(['later']);
  });

  it('can be cancelled', () => {
    vi.useFakeTimers({ now });
    const onExpire = vi.fn();

    const cancel = scheduleNextExpiry(
      [announcement('soon', true, '2026-12-16T12:05:00.000Z')],
      now,
      onExpire,
    );
    cancel?.();
    vi.advanceTimersByTime(10 * 60_000);

    expect(onExpire).not.toHaveBeenCalled();
  });

  it('schedules nothing when every announcement has expired', () => {
    expect(
      scheduleNextExpiry(
        [announcement('over', true, '2026-12-16T11:00:00.000Z')],
        now,
        vi.fn(),
      ),
    ).toBeUndefined();
  });
});

describe('currentTime', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('times an announcement fetched by a later refresh from when it arrived', () => {
    vi.useFakeTimers({ now });
    const lastExpiry = Date.now();
    vi.advanceTimersByTime(15 * 60_000);
    const onExpire = vi.fn();
    const fetchedLater = [
      announcement('later', true, '2026-12-16T12:20:00.000Z'),
    ];

    scheduleNextExpiry(fetchedLater, currentTime(lastExpiry), onExpire);
    vi.advanceTimersByTime(5 * 60_000);

    expect(onExpire).toHaveBeenCalledOnce();
    expect(
      visibleAnnouncements(fetchedLater, new Set(), currentTime(lastExpiry)),
    ).toEqual([]);
  });
});
