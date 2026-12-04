import { sdk } from '$lib';
import type {
  LocalRepositoryDto,
  RepositoryCheckImportResponseDto,
} from '$lib/fetch-client';
import { configureYucca } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import { toastManager } from '@immich/ui';
import { beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import ImportRepositoryModal from './ImportRepositoryModal.svelte';

vi.mock('$lib', () => ({
  sdk: {
    futoBackupsCheckImportRepository: vi.fn(),
    futoBackupsImportRepository: vi.fn(),
  },
}));

const repository = (online: boolean) =>
  ({
    id: 'repo',
    name: 'Photos',
    backends: { primary: { id: 'backend', type: 'local', online } },
  }) as LocalRepositoryDto;

const importButton = () =>
  page.getByRole('button', { name: 'Import', exact: true });
const keyField = () => page.getByLabelText('Repository key');

const open = async (check: RepositoryCheckImportResponseDto, online = true) => {
  vi.mocked(sdk.futoBackupsCheckImportRepository).mockResolvedValue(check);
  await render(ImportRepositoryModal, {
    repository: repository(online),
    onClose: vi.fn(),
  });
};

const serverError = (status: number) =>
  Object.assign(new Error(`Error: ${status}`), {
    status,
    data: { message: 'Raw server message' },
  });

beforeEach(() => {
  queryClient.clear();
  vi.spyOn(toastManager, 'danger');
  configureYucca({ api: 'orchestrator', language: 'en' });
});

it('names a different recovery key only when restic reports a wrong password', async () => {
  await open({ readable: false, reason: 'wrong-key' });

  await expect
    .element(page.getByText('This backup uses a different recovery key'))
    .toBeVisible();
  await expect
    .element(page.getByRole('link', { name: 'About recovery keys' }))
    .toHaveAttribute('href', 'https://docs.futo.cloud/guides/recovery-key');
  await expect.element(importButton()).toBeDisabled();

  await keyField().fill('correct horse battery staple');
  await expect.element(importButton()).toBeEnabled();
});

it('keeps the cause open when the read fails for an unknown reason', async () => {
  await open({ readable: false, reason: 'unknown' });

  await expect.element(page.getByText("Can't open this backup")).toBeVisible();
  await expect
    .element(page.getByText('This backup uses a different recovery key'))
    .not.toBeInTheDocument();
  await expect.element(keyField()).toBeVisible();
});

it('does not ask for a key when the folder is not a backup', async () => {
  await open({ readable: false, reason: 'not-a-repository' });

  await expect.element(page.getByText('There is no backup here')).toBeVisible();
  await expect.element(keyField()).not.toBeInTheDocument();
  await expect.element(importButton()).toBeDisabled();
});

it('blames unreachable storage rather than the key when the backend is offline', async () => {
  await open({ readable: false, reason: 'unknown' }, false);

  await expect
    .element(page.getByText("Can't reach where this backup is stored"))
    .toBeVisible();
  await expect.element(keyField()).not.toBeInTheDocument();
  await expect.element(importButton()).toBeDisabled();
});

it('allows importing a readable backup without a key', async () => {
  await open({ readable: true });

  await expect
    .element(page.getByText('Repository is readable and accessible!'))
    .toBeVisible();
  await expect.element(keyField()).not.toBeInTheDocument();
  await expect.element(importButton()).toBeEnabled();
});

it('reports a rejected key in its own words instead of the server message', async () => {
  vi.mocked(sdk.futoBackupsImportRepository).mockRejectedValue(
    serverError(400),
  );
  await open({ readable: false, reason: 'wrong-key' });

  await keyField().fill('wrong key');
  await importButton().click();

  await vi.waitFor(() =>
    expect(toastManager.danger).toHaveBeenCalledWith(
      "This key doesn't open this backup",
    ),
  );
  expect(toastManager.danger).not.toHaveBeenCalledWith(
    expect.stringContaining('Raw server message'),
  );
});

it('reports any other import failure in its own words instead of the server message', async () => {
  vi.mocked(sdk.futoBackupsImportRepository).mockRejectedValue(
    serverError(500),
  );
  await open({ readable: true });

  await importButton().click();

  await vi.waitFor(() =>
    expect(toastManager.danger).toHaveBeenCalledWith(
      'Failed to import repository',
    ),
  );
  expect(toastManager.danger).not.toHaveBeenCalledWith(
    expect.stringContaining('Raw server message'),
  );
});
