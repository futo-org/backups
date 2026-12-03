import {
  futoBackupsDeleteBackend,
  futoBackupsGetBackendReferences,
  type BackendDto,
  type BackendReferencesResponseDto,
} from '$lib/fetch-client';
import { configureYucca } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import { backendKeys } from '$lib/services/backend.service';
import { beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import DeleteBackendModal from './DeleteBackendModal.svelte';

vi.mock('$lib/fetch-client', { spy: true });

const backend: BackendDto = {
  id: 'backend-1',
  type: 'local',
  description: '/mnt/backups',
  isOnline: true,
};

const references = (
  overrides: Partial<BackendReferencesResponseDto> = {},
): BackendReferencesResponseDto => ({
  repositories: [{ id: 'repository-1', name: 'Photos' }],
  schedules: [],
  immichIntegration: false,
  removable: true,
  canDeleteData: true,
  ...overrides,
});

const removeButton = () =>
  page.getByRole('button', { name: 'Remove storage', exact: true });

const open = async (response: BackendReferencesResponseDto) => {
  vi.mocked(futoBackupsGetBackendReferences).mockResolvedValue(response);
  const onClose = vi.fn();
  await render(DeleteBackendModal, { backend, onClose });
  return onClose;
};

beforeEach(() => {
  vi.clearAllMocks();
  queryClient.clear();
  configureYucca({ api: 'orchestrator', language: 'en' });
  vi.mocked(futoBackupsDeleteBackend).mockResolvedValue(undefined as never);
});

it('keeps the backup data by default', async () => {
  const onClose = await open(references());

  await expect
    .element(
      page.getByText('The backup data stays in /mnt/backups.', {
        exact: false,
      }),
    )
    .toBeVisible();
  await removeButton().click();

  expect(futoBackupsDeleteBackend).toHaveBeenCalledWith('backend-1', {
    deleteData: false,
    detachSchedules: false,
  });
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
});

it('warns that the data is deleted when opted in', async () => {
  await open(references());

  await page
    .getByRole('switch', { name: 'Also delete the backup data' })
    .click();

  await expect
    .element(page.getByText('will be permanently deleted', { exact: false }))
    .toBeVisible();
  await page
    .getByRole('button', { name: 'Delete storage and data', exact: true })
    .click();

  expect(futoBackupsDeleteBackend).toHaveBeenCalledWith('backend-1', {
    deleteData: true,
    detachSchedules: false,
  });
});

it('takes the backups out of the schedules that use them', async () => {
  await open(
    references({ schedules: [{ id: 'schedule-1', name: 'Nightly' }] }),
  );

  await expect
    .element(
      page.getByText(
        'These backups will also be taken out of the schedules that use them: Nightly.',
      ),
    )
    .toBeVisible();
  await removeButton().click();

  expect(futoBackupsDeleteBackend).toHaveBeenCalledWith('backend-1', {
    deleteData: false,
    detachSchedules: true,
  });
});

it('does not offer to delete data the backend cannot delete', async () => {
  await open(references({ canDeleteData: false }));

  await expect
    .element(
      page.getByText('The backup data stays in /mnt/backups.', {
        exact: false,
      }),
    )
    .toBeVisible();
  await expect
    .element(page.getByRole('switch', { name: 'Also delete the backup data' }))
    .not.toBeInTheDocument();
});

it('refuses while the Immich integration backs up to the backend', async () => {
  await open(references({ immichIntegration: true }));

  await expect
    .element(
      page.getByText('Your Immich backup is stored here.', { exact: false }),
    )
    .toBeVisible();
  await expect.element(removeButton()).toBeDisabled();
});

it('says nothing else changes for a backend without backups', async () => {
  await open(references({ repositories: [] }));

  await expect
    .element(page.getByText('It holds no backups', { exact: false }))
    .toBeVisible();
  await expect
    .element(page.getByRole('switch', { name: 'Also delete the backup data' }))
    .not.toBeInTheDocument();
  await removeButton().click();

  expect(futoBackupsDeleteBackend).toHaveBeenCalledWith('backend-1', {
    deleteData: false,
    detachSchedules: false,
  });
});

it('keeps removal disabled when reloading what uses the backend fails', async () => {
  queryClient.setQueryDefaults(backendKeys.references('backend-1'), {
    retry: false,
  });
  queryClient.setQueryData(backendKeys.references('backend-1'), references());
  vi.mocked(futoBackupsGetBackendReferences).mockRejectedValue(
    new Error('offline'),
  );

  await render(DeleteBackendModal, { backend, onClose: vi.fn() });

  await expect.element(page.getByText('offline')).toBeVisible();
  await expect.element(removeButton()).toBeDisabled();
  expect(futoBackupsDeleteBackend).not.toHaveBeenCalled();
});
