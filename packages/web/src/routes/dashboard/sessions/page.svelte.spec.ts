import {
  revokeOtherWebSessions,
  revokeSession,
  type UserSessionDto,
} from '@futo-org/backups-api-client';
import { modalManager } from '@immich/ui';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SessionsPage from './page.test.svelte';

vi.mock('$app/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$app/navigation')>()),
  invalidateAll: vi.fn(),
}));

vi.mock('@futo-org/backups-api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@futo-org/backups-api-client')>()),
  revokeOtherWebSessions: vi.fn(),
  revokeSession: vi.fn(),
}));

const FIREFOX_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0';
const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const session = (overrides: Partial<UserSessionDto>): UserSessionDto => ({
  id: 'session',
  kind: 'web',
  current: false,
  createdAt: '2026-12-01T10:00:00.000Z',
  lastSeenAt: '2026-12-17T10:00:00.000Z',
  lastSeenIp: '203.0.113.7',
  userAgent: null,
  connection: null,
  ...overrides,
});

const data = (sessions: UserSessionDto[]) => ({
  user: null,
  showFamily: false,
  showBilling: false,
  sessions,
});

const dialog = () => vi.mocked(modalManager.showDialog).mock.calls[0][0];

describe('sessions page', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(revokeSession)
      .mockReset()
      .mockResolvedValue(undefined as never);
    vi.mocked(revokeOtherWebSessions)
      .mockReset()
      .mockResolvedValue({ revoked: 1 });
    vi.spyOn(modalManager, 'showDialog').mockResolvedValue(true);
  });

  it('names browsers from their user agent and marks this one', async () => {
    await render(SessionsPage, {
      data: data([
        session({ id: 'here', current: true, userAgent: FIREFOX_MAC }),
        session({ id: 'there', userAgent: CHROME_WINDOWS }),
      ]),
    });

    await expect.element(page.getByText('Firefox on macOS')).toBeVisible();
    await expect.element(page.getByText('Chrome on Windows')).toBeVisible();
    await expect.element(page.getByText('This browser')).toBeVisible();
    await expect
      .element(page.getByText('203.0.113.7', { exact: false }).first())
      .toBeVisible();
  });

  it('does not offer to sign out the current browser', async () => {
    await render(SessionsPage, {
      data: data([
        session({ id: 'here', current: true, userAgent: FIREFOX_MAC }),
      ]),
    });

    await expect
      .element(
        page.getByRole('button', { name: 'Options for Firefox on macOS' }),
      )
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole('button', { name: 'Sign out other browsers' }))
      .not.toBeInTheDocument();
  });

  it('warns that a signed-out device keeps the storage access it already has', async () => {
    await render(SessionsPage, {
      data: data([
        session({
          id: 'nas',
          kind: 'device',
          connection: {
            id: 'connection',
            name: 'nas.example.com',
            type: 'standalone',
          },
        }),
      ]),
    });

    await page
      .getByRole('button', { name: 'Options for nas.example.com' })
      .click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();

    expect(dialog()?.prompt).toMatch(/can no longer get new access/);
    expect(dialog()?.prompt).toMatch(/keeps working until it expires/);
    await vi.waitFor(() => expect(revokeSession).toHaveBeenCalledWith('nas'));
  });

  it('leaves the session alone when the dialog is dismissed', async () => {
    vi.mocked(modalManager.showDialog).mockResolvedValue(false);
    await render(SessionsPage, {
      data: data([session({ id: 'there', userAgent: CHROME_WINDOWS })]),
    });

    await page
      .getByRole('button', { name: 'Options for Chrome on Windows' })
      .click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();

    await vi.waitFor(() => expect(modalManager.showDialog).toHaveBeenCalled());
    expect(revokeSession).not.toHaveBeenCalled();
  });

  it('signs out every other browser at once', async () => {
    await render(SessionsPage, {
      data: data([
        session({ id: 'here', current: true, userAgent: FIREFOX_MAC }),
        session({ id: 'there', userAgent: CHROME_WINDOWS }),
      ]),
    });

    await page.getByRole('button', { name: 'Sign out other browsers' }).click();

    expect(dialog()?.prompt).toMatch(/your backup devices stay signed in/);
    await vi.waitFor(() => expect(revokeOtherWebSessions).toHaveBeenCalled());
  });
});
