import { rotateApiToken, type ApiTokenDto } from '@futo-org/backups-api-client';
import { beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import RotateApiTokenModal from './RotateApiTokenModal.svelte';

vi.mock('@futo-org/backups-api-client', () => ({
  rotateApiToken: vi.fn(),
}));

const token: ApiTokenDto = {
  id: 'token',
  name: 'grafana',
  prefix: 'fbt_abcdef01',
  scopes: ['repositories:read'],
  createdAt: '2026-12-01T10:00:00.000Z',
  expiresAt: '2026-12-10T10:00:00.000Z',
  lastUsedAt: null,
  lastUsedIp: null,
};

const rotated = {
  token: { ...token, prefix: 'fbt_12345678' },
  secret: 'fbt_new',
};

const regenerateButton = () =>
  page.getByRole('button', { name: 'Regenerate', exact: true });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(rotateApiToken).mockResolvedValue(rotated);
});

it('regenerates with a 30 day expiry by default and hands back the new secret', async () => {
  const onClose = vi.fn();
  await render(RotateApiTokenModal, { token, onClose });

  await expect
    .element(page.getByText('stops working right away', { exact: false }))
    .toBeVisible();
  await regenerateButton().click();

  await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith(rotated));
  const [id, request] = vi.mocked(rotateApiToken).mock.calls[0];
  expect(id).toBe('token');
  const days =
    (new Date(request.expiresAt!).getTime() - Date.now()) / 86_400_000;
  expect(days).toBeCloseTo(30, 1);
});

it('can regenerate a token that never expires', async () => {
  await render(RotateApiTokenModal, { token, onClose: vi.fn() });

  await page.getByRole('button', { name: 'Expiration' }).click();
  await page
    .getByRole('option', { name: 'No expiration', exact: true })
    .click();
  await regenerateButton().click();

  await vi.waitFor(() =>
    expect(rotateApiToken).toHaveBeenCalledWith('token', { expiresAt: null }),
  );
});

it('needs a valid custom date', async () => {
  await render(RotateApiTokenModal, { token, onClose: vi.fn() });

  await page.getByRole('button', { name: 'Expiration' }).click();
  await page.getByRole('option', { name: 'Custom date', exact: true }).click();

  await expect.element(regenerateButton()).toBeDisabled();
});
