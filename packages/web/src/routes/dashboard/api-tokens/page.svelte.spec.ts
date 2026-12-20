import { invalidateAll } from '$app/navigation';
import { revokeApiToken, type ApiTokenDto } from '@futo-org/backups-api-client';
import { formatShortDate } from '@futo-org/backups-orchestrator-ui';
import { modalManager } from '@immich/ui';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ApiTokenSecretModal from '$lib/components/api-tokens/ApiTokenSecretModal.svelte';
import RotateApiTokenModal from '$lib/components/api-tokens/RotateApiTokenModal.svelte';
import ApiTokensPage from './page.test.svelte';

vi.mock('$app/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$app/navigation')>()),
  invalidateAll: vi.fn(),
}));

vi.mock('@futo-org/backups-api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@futo-org/backups-api-client')>()),
  revokeApiToken: vi.fn(),
}));

const token = (overrides: Partial<ApiTokenDto>): ApiTokenDto => ({
  id: 'token',
  name: 'grafana',
  prefix: 'fbt_abcdef01',
  scopes: ['repositories:read'],
  createdAt: '2026-12-01T10:00:00.000Z',
  expiresAt: new Date(Date.now() + 10 * 86_400_000).toISOString(),
  lastUsedAt: null,
  lastUsedIp: null,
  ...overrides,
});

const data = (tokens: ApiTokenDto[]) => ({
  user: null,
  showFamily: false,
  showBilling: false,
  tokens,
});

describe('API tokens page', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(revokeApiToken)
      .mockReset()
      .mockResolvedValue(undefined as never);
    vi.spyOn(modalManager, 'showDialog').mockResolvedValue(true);
  });

  it('says when there are no tokens', async () => {
    await render(ApiTokensPage, { data: data([]) });

    await expect.element(page.getByText('No API tokens yet.')).toBeVisible();
  });

  it('shows what each token can do and when it expires', async () => {
    await render(ApiTokensPage, {
      data: data([
        token({
          id: 'grafana',
          scopes: ['repositories:write', 'billing:read'],
          lastUsedAt: '2026-12-19T10:00:00.000Z',
          lastUsedIp: '203.0.113.7',
        }),
        token({ id: 'cron', name: 'cron', expiresAt: null }),
        token({
          id: 'old',
          name: 'old',
          expiresAt: '2026-01-01T00:00:00.000Z',
        }),
        token({
          id: 'soon',
          name: 'soon',
          expiresAt: '2099-03-01T23:59:59.999Z',
        }),
      ]),
    });

    await expect
      .element(
        page.getByText('Backups: read and write · Billing: read', {
          exact: false,
        }),
      )
      .toBeVisible();
    await expect
      .element(page.getByText('203.0.113.7', { exact: false }))
      .toBeVisible();
    await expect.element(page.getByText('Never expires')).toBeVisible();
    await expect
      .element(
        page.getByText(
          `Expired ${formatShortDate('2026-01-01T00:00:00.000Z')}`,
        ),
      )
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          `Expires ${formatShortDate('2099-03-01T23:59:59.999Z')}`,
        ),
      )
      .toBeVisible();
  });

  it('shows the secret once after creating a token', async () => {
    const show = vi
      .spyOn(modalManager, 'show')
      .mockResolvedValueOnce({
        token: token({ scopes: ['connections:read'] }),
        secret: 'fbt_secret',
      } as never)
      .mockResolvedValueOnce(undefined as never);
    await render(ApiTokensPage, { data: data([]) });

    await page.getByRole('button', { name: 'Create API token' }).click();

    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(2));
    expect(show.mock.calls[1][1]).toEqual({
      secret: 'fbt_secret',
      scopes: ['connections:read'],
    });
  });

  const regenerateTo = (secret: string) => {
    const show = modalManager.show.bind(modalManager);
    return vi.spyOn(modalManager, 'show').mockImplementation(((
      component: unknown,
      props: unknown,
    ) => {
      if (component === RotateApiTokenModal) {
        return Promise.resolve({
          token: token({ scopes: ['billing:read'] }),
          secret,
        });
      }
      if (component === ApiTokenSecretModal) {
        return Promise.resolve();
      }
      return show(component as never, props as never);
    }) as never);
  };

  const regenerate = async (name: string) => {
    await page.getByRole('button', { name: `Options for ${name}` }).click();
    await page.getByRole('menuitem', { name: 'Regenerate' }).click();
  };

  it('shows the new secret after regenerating a token', async () => {
    const shown = regenerateTo('fbt_rotated');
    await render(ApiTokensPage, { data: data([token({ id: 'grafana' })]) });

    await regenerate('grafana');

    await vi.waitFor(() =>
      expect(shown).toHaveBeenCalledWith(ApiTokenSecretModal, {
        secret: 'fbt_rotated',
        scopes: ['billing:read'],
      }),
    );
    expect(shown).toHaveBeenCalledWith(RotateApiTokenModal, {
      token: expect.objectContaining({ id: 'grafana' }),
    });
  });

  it('still shows the new secret when refreshing the list fails', async () => {
    vi.mocked(invalidateAll).mockRejectedValueOnce(new Error('offline'));
    const shown = regenerateTo('fbt_rotated');
    await render(ApiTokensPage, { data: data([token({ id: 'grafana' })]) });

    await regenerate('grafana');

    await vi.waitFor(() =>
      expect(shown).toHaveBeenCalledWith(ApiTokenSecretModal, {
        secret: 'fbt_rotated',
        scopes: ['billing:read'],
      }),
    );
    await expect
      .element(page.getByText('Unable to refresh the API tokens.'))
      .toBeVisible();
  });

  it('revokes a token after confirmation', async () => {
    await render(ApiTokensPage, { data: data([token({ id: 'grafana' })]) });

    await page.getByRole('button', { name: 'Options for grafana' }).click();
    await page.getByRole('menuitem', { name: 'Revoke' }).click();

    await vi.waitFor(() =>
      expect(revokeApiToken).toHaveBeenCalledWith('grafana'),
    );
  });

  it('keeps the token when the dialog is dismissed', async () => {
    vi.mocked(modalManager.showDialog).mockResolvedValue(false);
    await render(ApiTokensPage, { data: data([token({ id: 'grafana' })]) });

    await page.getByRole('button', { name: 'Options for grafana' }).click();
    await page.getByRole('menuitem', { name: 'Revoke' }).click();

    await vi.waitFor(() => expect(modalManager.showDialog).toHaveBeenCalled());
    expect(revokeApiToken).not.toHaveBeenCalled();
  });
});
