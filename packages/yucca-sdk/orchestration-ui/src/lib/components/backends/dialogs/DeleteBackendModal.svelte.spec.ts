import {
  futoBackupsDeleteBackend,
  futoBackupsGetBackendReferences,
  futoBackupsOnboardingStatus,
  type OnboardingStatusResponseDto,
  type BackendDto,
  type BackendReferencesResponseDto,
} from '$lib/fetch-client';
import { configureYucca } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import { backendKeys } from '$lib/services/backend.service';
import { beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { openUrl } from '$lib/utils/url';
import DeleteBackendModal from './DeleteBackendModal.svelte';

vi.mock('$lib/fetch-client', { spy: true });
vi.mock('$lib/utils/url', { spy: true });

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
  canDeleteData: true,
  ...overrides,
});

const removeButton = () =>
  page.getByRole('button', { name: 'Remove storage', exact: true });

const open = async (
  response: BackendReferencesResponseDto,
  target: BackendDto = backend,
) => {
  vi.mocked(futoBackupsGetBackendReferences).mockResolvedValue(response);
  const onClose = vi.fn();
  await render(DeleteBackendModal, { backend: target, onClose });
  return onClose;
};

const account: BackendDto = {
  id: 'cloud',
  type: 'yucca',
  description: 'FUTO Backups',
  isOnline: true,
  email: 'user@example.com',
};

const onboardingStatus = (requiresAuthentication: boolean) =>
  ({ requiresAuthentication }) as OnboardingStatusResponseDto;

beforeEach(() => {
  vi.clearAllMocks();
  queryClient.clear();
  configureYucca({ api: 'orchestrator', language: 'en' });
  vi.mocked(futoBackupsDeleteBackend).mockResolvedValue(undefined as never);
  vi.mocked(openUrl).mockReturnValue(null);
  vi.mocked(futoBackupsOnboardingStatus).mockResolvedValue(
    onboardingStatus(false),
  );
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
    detachImmichIntegration: false,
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
    detachImmichIntegration: false,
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
    detachImmichIntegration: false,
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
    detachImmichIntegration: false,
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

it('unlinks the FUTO Backups account and keeps its backups in the cloud', async () => {
  const onClose = await open(
    references({
      canDeleteData: false,
      repositories: [{ id: 'r', name: 'Laptop' }],
    }),
    account,
  );

  await expect
    .element(
      page.getByText('stop using the FUTO Backups account user@example.com', {
        exact: false,
      }),
    )
    .toBeVisible();
  await expect
    .element(
      page.getByText('The backup stays in FUTO Backups', { exact: false }),
    )
    .toBeVisible();
  await expect
    .element(page.getByRole('switch', { name: 'Also delete the backup data' }))
    .not.toBeInTheDocument();
  await page
    .getByRole('button', { name: 'Unlink account', exact: true })
    .click();

  expect(futoBackupsDeleteBackend).toHaveBeenCalledWith('cloud', {
    deleteData: false,
    detachSchedules: false,
    detachImmichIntegration: false,
  });
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
});

it('warns that unlinking turns off the login when the server requires one', async () => {
  vi.mocked(futoBackupsOnboardingStatus).mockResolvedValue(
    onboardingStatus(true),
  );

  await open(references({ canDeleteData: false, repositories: [] }), account);

  await expect
    .element(
      page.getByText('anyone who can reach it can open it', { exact: false }),
    )
    .toBeVisible();
});

it('unlinks from Immich by turning off the Immich integration', async () => {
  const onClose = await open(
    references({
      canDeleteData: false,
      repositories: [{ id: 'r', name: 'Immich' }],
      immichIntegration: true,
    }),
    account,
  );

  await expect
    .element(
      page.getByText('Immich stops backing up to FUTO Backups', {
        exact: false,
      }),
    )
    .toBeVisible();
  await page
    .getByRole('button', { name: 'Unlink account', exact: true })
    .click();

  expect(futoBackupsDeleteBackend).toHaveBeenCalledWith('cloud', {
    deleteData: false,
    detachSchedules: false,
    detachImmichIntegration: true,
  });
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
  expect(openUrl).not.toHaveBeenCalled();
});

it('still lists the other schedules it takes the backups out of when unlinking from Immich', async () => {
  await open(
    references({
      canDeleteData: false,
      repositories: [
        { id: 'r', name: 'Immich' },
        { id: 'o', name: 'Laptop' },
      ],
      schedules: [{ id: 'x', name: 'Nightly laptop' }],
      immichIntegration: true,
    }),
    account,
  );

  await expect
    .element(
      page.getByText('Immich stops backing up to FUTO Backups', {
        exact: false,
      }),
    )
    .toBeVisible();
  await expect
    .element(page.getByText('Nightly laptop', { exact: false }))
    .toBeVisible();
});

it('opens FUTO Backups to delete the backups when unlinking and deleting', async () => {
  await open(
    references({
      canDeleteData: false,
      repositories: [{ id: 'r', name: 'Immich' }],
      immichIntegration: true,
    }),
    { ...account, webUrl: 'https://backups.example' },
  );

  await page.getByRole('switch', { name: 'Also delete the backups' }).click();
  await expect
    .element(page.getByText('This cannot be undone', { exact: false }))
    .toBeVisible();
  vi.mocked(futoBackupsDeleteBackend).mockReturnValue(new Promise(() => {}));
  await page
    .getByRole('button', { name: 'Unlink and delete', exact: true })
    .click();

  expect(openUrl).toHaveBeenCalledWith(
    'https://backups.example/dashboard/connections',
    '_blank',
  );
});

it('does not offer deleting the backups without a FUTO Backups web address', async () => {
  await open(references({ canDeleteData: false }), account);

  await expect
    .element(page.getByRole('button', { name: 'Unlink account', exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole('switch', { name: 'Also delete the backups' }))
    .not.toBeInTheDocument();
});
