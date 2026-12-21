import { createApiToken } from '@futo-org/backups-api-client';
import { beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import CreateApiTokenModal from './CreateApiTokenModal.svelte';

vi.mock('@futo-org/backups-api-client', () => ({
  createApiToken: vi.fn(),
}));

const created = {
  token: {
    id: 'token',
    name: 'grafana',
    prefix: 'fbt_abcdef01',
    scopes: ['repositories:read' as const],
    createdAt: '2026-12-20T10:00:00.000Z',
    expiresAt: null,
    lastUsedAt: null,
    lastUsedIp: null,
  },
  secret: 'fbt_secret',
};

const createButton = () =>
  page.getByRole('button', { name: 'Create', exact: true });

const choose = async (select: string, option: string) => {
  await page.getByRole('button', { name: select }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createApiToken).mockResolvedValue(created);
});

it('needs a name and at least one scope', async () => {
  await render(CreateApiTokenModal, { onClose: vi.fn() });

  await expect.element(createButton()).toBeDisabled();
  await page.getByRole('textbox', { name: 'Name' }).fill('grafana');
  await expect.element(createButton()).toBeDisabled();

  await choose('Backups', 'Read');
  await expect.element(createButton()).toBeEnabled();
});

it('creates a token with the chosen scopes and a 30 day expiry by default', async () => {
  const onClose = vi.fn();
  await render(CreateApiTokenModal, { onClose });

  await page.getByRole('textbox', { name: 'Name' }).fill('grafana');
  await choose('Backups', 'Read and write');
  await choose('Billing', 'Read');
  await createButton().click();

  await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith(created));
  const [request] = vi.mocked(createApiToken).mock.calls[0];
  expect(request.name).toBe('grafana');
  expect(request.scopes).toEqual(['repositories:write', 'billing:read']);
  const days =
    (new Date(request.expiresAt!).getTime() - Date.now()) / 86_400_000;
  expect(days).toBeCloseTo(30, 1);
});

it('warns about and sends a token that never expires', async () => {
  const onClose = vi.fn();
  await render(CreateApiTokenModal, { onClose });

  await page.getByRole('textbox', { name: 'Name' }).fill('cron');
  await choose('Backup reports', 'Read and write');
  await choose('Expiration', 'No expiration');

  await expect
    .element(page.getByText('works until you revoke it', { exact: false }))
    .toBeVisible();
  await createButton().click();

  await vi.waitFor(() =>
    expect(createApiToken).toHaveBeenCalledWith({
      name: 'cron',
      scopes: ['metrics:write'],
      expiresAt: null,
    }),
  );
});

it('cannot be dismissed while the token is being created', async () => {
  let respond!: (value: typeof created) => void;
  vi.mocked(createApiToken).mockReturnValue(
    new Promise((resolve) => {
      respond = resolve;
    }),
  );
  const onClose = vi.fn();
  await render(CreateApiTokenModal, { onClose });

  await page.getByRole('textbox', { name: 'Name' }).fill('grafana');
  await choose('Backups', 'Read');
  await createButton().click();
  await vi.waitFor(() => expect(createApiToken).toHaveBeenCalled());

  await page.getByRole('button', { name: 'Close' }).click();
  expect(onClose).not.toHaveBeenCalled();

  respond(created);
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith(created));
  expect(onClose).toHaveBeenCalledTimes(1);
});
