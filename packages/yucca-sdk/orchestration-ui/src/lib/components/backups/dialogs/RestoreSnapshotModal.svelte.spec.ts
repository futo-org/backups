import { sdk } from '$lib';
import { modalManager } from '@immich/ui';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import RestoreSnapshotModal from './RestoreSnapshotModal.svelte';

vi.mock('$lib', () => ({
  sdk: {
    futoBackupsRestoreSnapshot: vi.fn(),
  },
}));

const restoreButton = () =>
  page.getByRole('button', { name: 'Restore', exact: true });

afterEach(() => {
  vi.clearAllMocks();
});

it('offers an in-place restore', async () => {
  await render(RestoreSnapshotModal, {
    repository: 'repository',
    snapshot: 'snapshot',
    onClose: vi.fn(),
  });

  await expect
    .element(page.getByRole('switch', { name: 'In-place restore' }))
    .toBeVisible();
  await expect.element(restoreButton()).toBeEnabled();
});

it('restores a restore-only repository into a chosen folder only', async () => {
  vi.spyOn(modalManager, 'open').mockReturnValue(undefined as never);
  vi.mocked(sdk.futoBackupsRestoreSnapshot).mockResolvedValue({ jobId: 'job' });
  const onClose = vi.fn();
  await render(RestoreSnapshotModal, {
    repository: 'repository',
    snapshot: 'snapshot',
    restoreOnly: true,
    onClose,
  });

  await expect
    .element(page.getByRole('switch', { name: 'In-place restore' }))
    .not.toBeInTheDocument();
  await expect.element(restoreButton()).toBeDisabled();

  await page.getByRole('textbox', { name: 'Target' }).fill('/tmp/restored');
  await restoreButton().click();

  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(sdk.futoBackupsRestoreSnapshot).toHaveBeenCalledWith(
    'repository',
    'snapshot',
    {
      include: [],
      target: '/tmp/restored',
    },
  );
});
