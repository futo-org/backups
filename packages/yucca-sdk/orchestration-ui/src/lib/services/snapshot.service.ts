import { modalIcon } from '$lib/host';
import { sdk } from '$lib';
import RestoreSnapshotModal from '$lib/components/backups/dialogs/RestoreSnapshotModal.svelte';
import RollbackSnapshotModal from '$lib/components/backups/dialogs/RollbackSnapshotModal.svelte';
import {
  futoBackupsGetSnapshots,
  type ImmichRollbackRequestDto,
  type RepositorySnapshotRestoreFromPointRequestDto,
  type RepositorySnapshotRestoreRequestDto,
  type SnapshotDto,
} from '$lib/fetch-client';
import { queryClient } from '$lib/query-client';
import type { JobUpdateEvent } from '$lib/services/job.service';
import { handleError } from '$lib/utils/handle-error';
import { modalManager, toastManager, type ActionItem } from '@immich/ui';
import { mdiBackupRestore, mdiDeleteOutline, mdiHistory } from '@mdi/js';
import { createMutation, createQuery } from '@tanstack/svelte-query';
import { gt, msg } from 'svelte-i18n-lingui';

export const snapshotKeys = {
  byRepository: (id: string) => ['snapshots', id] as const,
};

export const useSnapshots = (repositoryId: string) =>
  createQuery(
    () => ({
      queryKey: snapshotKeys.byRepository(repositoryId),
      queryFn: () =>
        futoBackupsGetSnapshots(repositoryId).then(({ snapshots }) =>
          snapshots.toSorted((a, b) => b.time.localeCompare(a.time)),
        ),
    }),
    () => queryClient,
  );

export const useSnapshotEventHandler = () => {
  return {
    onJobUpdate(event: JobUpdateEvent) {
      if (event.data.job.status === 'complete') {
        void queryClient.invalidateQueries({
          queryKey: snapshotKeys.byRepository(event.data.repositoryId),
        });
      }
    },
  };
};

export const useRemoveSnapshot = (repositoryId: string) => {
  return (snapshotId: string) => {
    queryClient.setQueryData(
      snapshotKeys.byRepository(repositoryId),
      (data: SnapshotDto[] | undefined) => {
        return data ? data.filter((entry) => entry.id !== snapshotId) : void 0;
      },
    );
  };
};

export const handleGetSnapshots = async (repositoryId: string) => {
  try {
    return await sdk.futoBackupsGetSnapshots(repositoryId);
  } catch (error) {
    handleError(error, gt`Failed to load snapshots`);
    throw error;
  }
};

export const useRestoreSnapshot = () =>
  createMutation(
    () => ({
      mutationFn: ({
        repositoryId,
        snapshotId,
        options,
      }: {
        repositoryId: string;
        snapshotId: string;
        options: RepositorySnapshotRestoreRequestDto;
      }) => sdk.futoBackupsRestoreSnapshot(repositoryId, snapshotId, options),
      onError: (error) => handleError(error, gt`Failed to start restore`),
    }),
    () => queryClient,
  );

export const handleRestoreFromPoint = async (
  repositoryId: string,
  snapshotId: string,
  backendId: string,
  options: RepositorySnapshotRestoreFromPointRequestDto,
) => {
  try {
    return await sdk.futoBackupsRestoreFromPoint(
      repositoryId,
      snapshotId,
      backendId,
      options,
    );
  } catch (error) {
    handleError(error, gt`Failed to start restore`);
  }
};

export const handleForgetSnapshot = async (
  repositoryId: string,
  snapshotId: string,
) => {
  toastManager.info(gt`Deleting snapshot`, {
    id: snapshotId,
    timeout: null!,
  });

  try {
    await sdk.futoBackupsForgetSnapshot(repositoryId, snapshotId);
    toastManager.success(gt`Deleted snapshot`);
  } catch (error) {
    handleError(error, gt`Failed to delete snapshot`);
    throw error;
  } finally {
    (toastManager as never as { remove(target: { id: string }): void }).remove({
      id: snapshotId,
    });
  }
};

export const useRollbackSnapshot = () =>
  createMutation(
    () => ({
      mutationFn: (dto: ImmichRollbackRequestDto) =>
        sdk.futoBackupsStartImmichRollback(dto),
      onError: (error) => handleError(error, gt`Failed to start rollback`),
    }),
    () => queryClient,
  );

export const handleGetSnapshotListing = async (
  id: string,
  snapshotId: string,
  path?: string,
) => {
  try {
    return await sdk.futoBackupsGetSnapshotListing(id, snapshotId, { path });
  } catch (error) {
    handleError(error, gt`Failed to load directory listing`);
    throw error;
  }
};

export const getSnapshotActions = (
  repositoryId: string,
  snapshot: SnapshotDto,
  t: typeof gt,
  immich?: boolean,
  restoreOnly?: boolean,
): Record<'Restore' | 'Rollback' | 'Delete', ActionItem> => {
  const removeSnapshot = useRemoveSnapshot(repositoryId);

  const Restore: ActionItem = {
    title: t(msg`Restore files…`),
    icon: mdiBackupRestore,
    onAction: () =>
      void modalManager.open(RestoreSnapshotModal, {
        repository: repositoryId,
        snapshot: snapshot.id,
        restoreOnly,
      }),
  };

  const Rollback: ActionItem = {
    title: t(msg`Roll back all of Immich to this snapshot…`),
    icon: mdiHistory,
    color: 'danger',
    onAction: () =>
      void modalManager.open(RollbackSnapshotModal, {
        repository: repositoryId,
        snapshot: snapshot.id,
        time: snapshot.time,
      }),
    $if: () => immich === true,
  };

  const Delete: ActionItem = {
    title: t(msg`Delete`),
    icon: mdiDeleteOutline,
    color: 'danger',
    onAction: async () => {
      const confirm = await modalManager.showDialog({
        icon: modalIcon(),
        confirmText: t(msg`Delete`),
        title: t(msg`Delete snapshot`),
        prompt: t(msg`This snapshot will be permanently removed.`),
      });

      if (!confirm) {
        return;
      }

      await handleForgetSnapshot(repositoryId, snapshot.id);
      removeSnapshot(snapshot.id);
    },
    $if: () => !restoreOnly,
  };

  return { Restore, Rollback, Delete };
};
