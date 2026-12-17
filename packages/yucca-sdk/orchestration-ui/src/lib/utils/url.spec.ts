import { openUrl, toOpenableUrl } from '$lib/utils/url';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('toOpenableUrl', () => {
  it.each([
    'https://idp.test/authorize?ticket=1',
    'http://localhost:8092/device',
  ])('accepts %s', (url) => {
    expect(toOpenableUrl(url)).toBe(url);
  });

  it.each([
    'javascript:alert(1)',
    ' JavaScript:alert(1)',
    '\tjava\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    '/relative/path',
  ])('rejects %j', (url) => {
    expect(() => toOpenableUrl(url)).toThrow();
  });
});

const stubOpen = (tab: Window | null) => {
  const open = vi.fn(() => tab);
  vi.stubGlobal('window', { open });
  vi.stubGlobal('location', { href: 'http://immich.test/settings' });

  return open;
};

describe('openUrl', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens the page in a tab that cannot reach back to this one', () => {
    const tab = { opener: {} } as Window;
    stubOpen(tab);

    expect(openUrl('https://checkout.stripe.test/session', '_blank')).toBe(tab);
    expect(tab.opener).toBeNull();
  });

  it('opens a path on this page', () => {
    const open = stubOpen({} as Window);

    openUrl('/api/futo-backups/jobs/1/download', '_blank');

    expect(open).toHaveBeenCalledWith(
      'http://immich.test/api/futo-backups/jobs/1/download',
      '_blank',
    );
  });

  it('reports a tab the browser blocked', () => {
    stubOpen(null);

    expect(
      openUrl('https://checkout.stripe.test/session', '_blank'),
    ).toBeNull();
  });

  it('refuses to open a script URL', () => {
    const open = stubOpen(null);

    expect(() => openUrl('javascript:alert(1)', '_blank')).toThrow();
    expect(open).not.toHaveBeenCalled();
  });
});
