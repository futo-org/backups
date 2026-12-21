import { updateApiToken, type ApiTokenDto } from '@futo-org/backups-api-client';
import { beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import RenameApiTokenModal from './RenameApiTokenModal.svelte';

vi.mock('@futo-org/backups-api-client', () => ({
  updateApiToken: vi.fn(),
}));

const token: ApiTokenDto = {
  id: 'token',
  name: 'grafana',
  prefix: 'fbt_abcdef01',
  scopes: ['repositories:read'],
  createdAt: '2026-12-01T10:00:00.000Z',
  expiresAt: null,
  lastUsedAt: null,
  lastUsedIp: null,
};

const saveButton = () => page.getByRole('button', { name: 'Save' });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(updateApiToken).mockResolvedValue({ ...token, name: 'dashboards' });
});

it('needs a different, non-empty name', async () => {
  await render(RenameApiTokenModal, { token, onClose: vi.fn() });

  await expect.element(saveButton()).toBeDisabled();
  await page.getByRole('textbox', { name: 'Name' }).fill('   ');
  await expect.element(saveButton()).toBeDisabled();
});

it('saves the trimmed name', async () => {
  const onClose = vi.fn();
  await render(RenameApiTokenModal, { token, onClose });

  await page.getByRole('textbox', { name: 'Name' }).fill('  dashboards ');
  await saveButton().click();

  await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
  expect(updateApiToken).toHaveBeenCalledWith('token', { name: 'dashboards' });
});
