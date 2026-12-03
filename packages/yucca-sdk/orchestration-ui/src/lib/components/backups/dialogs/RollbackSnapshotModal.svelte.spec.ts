import { sdk } from '$lib';
import { configureYucca } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import { beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import RollbackSnapshotModal from './RollbackSnapshotModal.svelte';

vi.mock('$lib', () => ({
  sdk: { futoBackupsStartImmichRollback: vi.fn() },
}));

const rollBack = () =>
  page.getByRole('button', { name: 'Roll back Immich', exact: true });

beforeEach(() => {
  vi.mocked(sdk.futoBackupsStartImmichRollback)
    .mockReset()
    .mockResolvedValue(undefined as never);
  queryClient.clear();
  configureYucca({ api: 'orchestrator', language: 'en' });
});

it('warns that later changes are lost and only rolls back once acknowledged', async () => {
  const onClose = vi.fn();
  await render(RollbackSnapshotModal, {
    repository: 'repo',
    snapshot: 'snap',
    time: '2026-11-02T10:00:00Z',
    onClose,
  });

  await expect
    .element(
      page.getByText(/Everything added or changed since .* will be lost\./),
    )
    .toBeVisible();
  await expect.element(rollBack()).toBeDisabled();

  await page.getByRole('checkbox').click();
  await rollBack().click();

  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(sdk.futoBackupsStartImmichRollback).toHaveBeenCalledWith({
    repositoryId: 'repo',
    snapshotId: 'snap',
  });
});
