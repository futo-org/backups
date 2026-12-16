import type { AnnouncementDto } from '$lib/fetch-client';
import { visibleAnnouncements } from '$lib/services/announcement.service.svelte';
import { describe, expect, it } from 'vitest';

const announcement = (id: string, dismissable: boolean): AnnouncementDto => ({
  id,
  title: id,
  body: '',
  severity: 'info',
  dismissable,
  link: null,
  expiresAt: '2030-01-01T00:00:00.000Z',
});

describe('visibleAnnouncements', () => {
  it('hides dismissed announcements', () => {
    const items = [announcement('a', true), announcement('b', true)];

    expect(
      visibleAnnouncements(items, new Set(['a'])).map(({ id }) => id),
    ).toEqual(['b']);
  });

  it('keeps an announcement that can no longer be dismissed', () => {
    const items = [announcement('a', false)];

    expect(
      visibleAnnouncements(items, new Set(['a'])).map(({ id }) => id),
    ).toEqual(['a']);
  });
});
