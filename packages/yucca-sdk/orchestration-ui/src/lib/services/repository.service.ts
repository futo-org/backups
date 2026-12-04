import { sdk } from '$lib';
import ConfigureRepositoryModal from '$lib/components/backups/dialogs/ConfigureRepositoryModal.svelte';
import ImportRepositoryModal from '$lib/components/backups/dialogs/ImportRepositoryModal.svelte';
import RemoveDeletedRepositoryModal from '$lib/components/backups/dialogs/RemoveDeletedRepositoryModal.svelte';
import ViewStatusModal from '$lib/components/backups/dialogs/ViewStatusModal.svelte';
import MetricsHistoryModal from '$lib/components/backups/metrics-history/MetricsHistoryModal.svelte';
import RunHistoryModal from '$lib/components/backups/run-history/RunHistoryModal.svelte';
import SnapshotsListModal from '$lib/components/backups/snapshots-list/SnapshotsListModal.svelte';
import { SocketEvent } from '$lib/events';
import {
  futoBackupsInspectRepositories,
  futoBackupsReconfigureRepositoryPrimaryBackend,
  futoBackupsUpdateRepository,
  type InspectedLocalRepositoryDto,
  type LocalRepositoryDto,
  type RepositoryBackupStateDto,
  type RepositoryCreateRequestDto,
  type RepositoryUpdateRequestDto,
} from '$lib/fetch-client';
import { getProvider } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import {
  type JobCreateEvent,
  type JobTickEvent,
  type JobUpdateEvent,
} from '$lib/services/job.service';
import { snapshotKeys } from '$lib/services/snapshot.service';
import {
  applyBackupJobCreate,
  applyBackupJobTick,
  applyBackupJobUpdate,
  shouldRefetchBackupState,
} from '$lib/utils/backup-status';
import { handleError } from '$lib/utils/handle-error';
import { openUrl } from '$lib/utils/url';
import { createTicket } from '@futo-org/backups-api-client';
import { modalManager, toastManager, type ActionItem } from '@immich/ui';
import {
  mdiCog,
  mdiFormatListBulletedType,
  mdiHistory,
  mdiImport,
  mdiListStatus,
  mdiOpenInNew,
  mdiPlay,
  mdiTrashCan,
} from '@mdi/js';
import { createMutation, createQuery } from '@tanstack/svelte-query';
import { gt, msg } from 'svelte-i18n-lingui';

export const repositoryKeys = {
  all: ['repositories'] as const,
  inspect: (backendId?: string) =>
    ['repositories', 'inspect', backendId] as const,
  checkImport: (id: string, backendId: string) =>
    ['repositories', id, 'check-import', backendId] as const,
};

export const useRepositories = (initialData?: LocalRepositoryDto[]) =>
  createQuery(
    () => ({
      queryKey: repositoryKeys.all,
      queryFn: () =>
        getProvider()
          .getRepositories()
          .then(({ repositories }) => repositories),
      initialData,
    }),
    () => queryClient,
  );

export const useInspectRepositories = (
  backendId?: string,
  initialData?: InspectedLocalRepositoryDto[],
) =>
  createQuery(
    () => ({
      queryKey: repositoryKeys.inspect(backendId),
      queryFn: () =>
        futoBackupsInspectRepositories({ backend: backendId }).then(
          ({ repositories }) => repositories,
        ),
      initialData,
    }),
    () => queryClient,
  );

export const useRepositoryEventHandler = () => {
  return {
    onRepositoryCreate(event: SocketEvent<{ repository: LocalRepositoryDto }>) {
      queryClient.setQueryData(
        repositoryKeys.all,
        (data: LocalRepositoryDto[] | undefined) => {
          return data
            ? [
                ...data.filter(
                  (entry) => entry.id !== event.data.repository.id,
                ),
                event.data.repository,
              ]
            : void 0;
        },
      );
    },
    onRepositoryUpdate(
      event: SocketEvent<{
        repositoryId: string;
        repository: Partial<LocalRepositoryDto>;
      }>,
    ) {
      queryClient.setQueryData(
        repositoryKeys.all,
        (data: LocalRepositoryDto[] | undefined) => {
          return data
            ? data.map((entry) =>
                entry.id === event.data.repositoryId
                  ? { ...entry, ...event.data.repository }
                  : entry,
              )
            : void 0;
        },
      );
    },
    onRepositoryDelete(event: SocketEvent<{ repositoryId: string }>) {
      queryClient.setQueryData(
        repositoryKeys.all,
        (data: LocalRepositoryDto[] | undefined) =>
          data?.filter((entry) => entry.id !== event.data.repositoryId),
      );
    },
  };
};

const updateBackupState = (
  repositoryId: string,
  update: (state: RepositoryBackupStateDto) => RepositoryBackupStateDto,
) =>
  queryClient.setQueryData(
    repositoryKeys.all,
    (data: LocalRepositoryDto[] | undefined) => {
      const entry = data?.find(({ id }) => id === repositoryId);
      const backupState = entry?.backupState && update(entry.backupState);
      if (!data || !backupState || backupState === entry.backupState) {
        return data;
      }

      return data.map((repository) =>
        repository === entry ? { ...repository, backupState } : repository,
      );
    },
  );

const refetchRepositories = () =>
  void queryClient.invalidateQueries({
    queryKey: repositoryKeys.all,
    exact: true,
  });

const getCachedBackupState = (repositoryId: string) =>
  queryClient
    .getQueryData<LocalRepositoryDto[]>(repositoryKeys.all)
    ?.find(({ id }) => id === repositoryId)?.backupState;

export const useBackupStateEventHandler = () => ({
  onJobCreate({ data: { job } }: JobCreateEvent) {
    updateBackupState(job.repositoryId, (state) =>
      applyBackupJobCreate(state, job),
    );
  },
  onJobUpdate({ data: { jobId, repositoryId, job } }: JobUpdateEvent) {
    const cached = getCachedBackupState(repositoryId);
    updateBackupState(repositoryId, (state) =>
      applyBackupJobUpdate(state, jobId, job),
    );

    if (cached && shouldRefetchBackupState(cached, jobId, job)) {
      refetchRepositories();
    }
  },
  onJobTick({ data: { jobId, repositoryId, progress } }: JobTickEvent) {
    updateBackupState(repositoryId, (state) =>
      applyBackupJobTick(state, jobId, progress),
    );
  },
  onReconnect: refetchRepositories,
});

export const useCheckImportRepository = (id: string, backendId: string) =>
  createQuery(
    () => ({
      queryKey: repositoryKeys.checkImport(id, backendId),
      queryFn: () => sdk.futoBackupsCheckImportRepository(id, backendId),
    }),
    () => queryClient,
  );

export const useCreateRepository = () =>
  createMutation(
    () => ({
      mutationFn: (dto: RepositoryCreateRequestDto) =>
        sdk.futoBackupsCreateRepository(dto),
      onError: (error) => handleError(error, gt`Failed to create repository`),
      onSuccess: () =>
        queryClient.invalidateQueries({ queryKey: repositoryKeys.all }),
    }),
    () => queryClient,
  );

export const useImportRepository = () =>
  createMutation(
    () => ({
      mutationFn: ({
        id,
        backendId,
        key,
        restoreOnly,
      }: {
        id: string;
        backendId: string;
        key?: string;
        restoreOnly?: boolean;
      }) =>
        sdk.futoBackupsImportRepository(id, backendId, { key, restoreOnly }),
      onError: (error) => handleError(error, gt`Failed to import repository`),
    }),
    () => queryClient,
  );

export const useUpdateRepository = () =>
  createMutation(
    () => ({
      mutationFn: ({
        id,
        dto,
        local = false,
      }: {
        id: string;
        dto: RepositoryUpdateRequestDto;
        local?: boolean;
      }) =>
        local
          ? sdk.futoBackupsUpdateRepository(id, dto)
          : futoBackupsUpdateRepository(id, dto),
      onError: (error) => handleError(error, gt`Failed to update repository`),
    }),
    () => queryClient,
  );

export const useReconfigureRepositoryPrimaryBackend = () =>
  createMutation(
    () => ({
      mutationFn: ({ id, backendId }: { id: string; backendId: string }) =>
        futoBackupsReconfigureRepositoryPrimaryBackend(id, { backendId }),
      onSuccess: (_, { id }) =>
        queryClient.invalidateQueries({
          queryKey: snapshotKeys.byRepository(id),
        }),
      onError: (error) => handleError(error, gt`Failed to reconfigure backend`),
    }),
    () => queryClient,
  );

export const handleCreateBackup = async (id: string) => {
  try {
    const response = await sdk.futoBackupsCreateBackup(id);
    toastManager.info(gt`Started backup`);
    void modalManager.open(ViewStatusModal, {
      jobId: response.jobId,
      onRetry: () => void handleCreateBackup(id),
    });
    return response;
  } catch (error) {
    handleError(error, gt`Failed to start backup`);
    throw error;
  }
};

export const handlePruneRepository = async (id: string) => {
  try {
    const response = await sdk.futoBackupsPruneRepository(id);
    toastManager.info(gt`Cleaning up old backups`);
    void modalManager.open(ViewStatusModal, {
      jobId: response.jobId,
      onRetry: () => void handlePruneRepository(id),
    });
    return response;
  } catch (error) {
    handleError(error, gt`Failed to start cleanup`);
    throw error;
  }
};

const REMOTE_DELETION_SYNC_TIMEOUT_MS = 15 * 60 * 1000;

const isRepositoryGone = (error: unknown) =>
  (error as { status?: number }).status === 410;

const syncRemoteDeletion = (repositoryId: string) => {
  const stop = () => {
    window.removeEventListener('focus', onFocus);
    clearTimeout(timeout);
  };

  const onFocus = () =>
    void sdk
      .futoBackupsSyncRepositoryDeletion(repositoryId)
      .then(({ deleted }) => deleted && stop())
      .catch(stop);

  const timeout = setTimeout(stop, REMOTE_DELETION_SYNC_TIMEOUT_MS);
  window.addEventListener('focus', onFocus);
};

const handleRemoveDeletedRepository = async (repositoryId: string) => {
  const confirmed = await modalManager.show(RemoveDeletedRepositoryModal, {});
  if (!confirmed) {
    return;
  }

  try {
    await sdk.futoBackupsDeleteRepository(repositoryId);
  } catch (error) {
    handleError(error, gt`Failed to remove repository`);
    throw error;
  }
};

export const handleDeleteRepository = async (
  repositoryId: string,
  local?: boolean,
) => {
  try {
    const action = local ? sdk.futoBackupsCreateTicket : createTicket;

    const { redirectTo } = await action({
      action: 'repository.delete',
      repositoryId,
    });

    openUrl(redirectTo, '_blank');
  } catch (error) {
    if (local && isRepositoryGone(error)) {
      await handleRemoveDeletedRepository(repositoryId);
      return;
    }

    handleError(error, gt`Failed to start deletion`);
    throw error;
  }

  if (local) {
    syncRemoteDeletion(repositoryId);
  }
};

export const handleOpenWebApp = async (backendId: string) => {
  try {
    const { backends } = await sdk.futoBackupsGetBackends();
    const webUrl = backends.find(({ id }) => id === backendId)?.webUrl;
    if (!webUrl) {
      throw new Error(
        `No FUTO Backups web app is known for backend ${backendId}`,
      );
    }
    openUrl(new URL('/dashboard/backups', webUrl).href, '_blank');
  } catch (error) {
    handleError(error, gt`Failed to open FUTO Backups`);
  }
};

export const handleDisableWormRepository = async (
  repositoryId: string,
  local?: boolean,
) => {
  try {
    const action = local ? sdk.futoBackupsCreateTicket : createTicket;

    const { redirectTo } = await action({
      action: 'repository.disable-worm',
      repositoryId,
    });

    openUrl(redirectTo, '_blank');
  } catch (error) {
    handleError(error, gt`Failed to start disable write-only process`);
    throw error;
  }
};

export const getRepositoryActions = (
  repository: LocalRepositoryDto,
  t: typeof gt,
  local?: boolean,
) => {
  const online = Boolean(
    repository.configuration && repository.backends?.primary.online,
  );
  const configured = Boolean(repository.configuration);
  const restoreOnly = Boolean(repository.configuration?.restoreOnly);

  const BackupNow: ActionItem = {
    title: t(msg`Back up now`),
    icon: mdiPlay,
    onAction: () => void handleCreateBackup(repository.id),
    $if: () => online && !restoreOnly,
  };

  const Snapshots: ActionItem = {
    title: t(msg`Snapshots`),
    icon: mdiFormatListBulletedType,
    onAction: () => void modalManager.open(SnapshotsListModal, { repository }),
    $if: () => online,
  };

  const History: ActionItem = {
    title: t(msg`Run history`),
    icon: mdiListStatus,
    onAction: () => void modalManager.open(RunHistoryModal, { repository }),
    $if: () => configured,
  };

  const Configure: ActionItem = {
    title: t(msg`Configure`),
    icon: mdiCog,
    onAction: () =>
      void modalManager.open(ConfigureRepositoryModal, {
        repository: { ...repository, configuration: repository.configuration! },
      }),
    $if: () => configured,
  };

  const Import: ActionItem = {
    title: t(msg`Import`),
    icon: mdiImport,
    onAction: () =>
      void modalManager.open(ImportRepositoryModal, { repository }),
    $if: () => Boolean(repository.backends && !repository.configuration),
  };

  const MetricsHistory: ActionItem = {
    title: t(msg`Metrics history`),
    icon: mdiHistory,
    onAction: () => void modalManager.open(MetricsHistoryModal, { repository }),
    $if: () => !repository.backends,
  };

  const remoteOnlyBackend =
    repository.backends?.primary.type === 'yucca' && !configured
      ? repository.backends.primary
      : undefined;

  const Delete: ActionItem = {
    title: t(msg`Delete repository`),
    icon: mdiTrashCan,
    color: 'danger',
    onAction: () => void handleDeleteRepository(repository.id, local),
    $if: () =>
      !repository.backends ||
      (repository.backends.primary.type === 'yucca' && configured),
  };

  const DeleteOnWebApp: ActionItem = {
    title: t(msg`Delete on FUTO Backups`),
    icon: mdiOpenInNew,
    onAction: () => {
      if (remoteOnlyBackend) {
        void handleOpenWebApp(remoteOnlyBackend.id);
      }
    },
    $if: () => remoteOnlyBackend !== undefined,
  };

  return {
    BackupNow,
    Snapshots,
    History,
    Configure,
    Import,
    MetricsHistory,
    Delete,
    DeleteOnWebApp,
  };
};
