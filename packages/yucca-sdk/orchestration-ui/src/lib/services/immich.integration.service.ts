import BackupsRecoveryKeyModal from '$lib/components/onboarding/dialogs/BackupsRecoveryKeyModal.svelte';
import { modalManager, type ActionItem } from '@immich/ui';
import { mdiCloudUploadOutline, mdiCogOutline, mdiKeyOutline } from '@mdi/js';
import {
  futoBackupsConfigureImmichDatabaseDump,
  type ConfigureImmichDatabaseDumpRequestDto,
  futoBackupsGetImmichBackupStatus,
  futoBackupsIgnoreImmichDatabaseDumpWarning,
  type BackupStateKind,
  type ImmichBackupStatusDto,
  type JobProgressDto,
} from '$lib/fetch-client';
import { queryClient } from '$lib/query-client';
import { handleError } from '$lib/utils/handle-error';
import {
  applyBackupJobTick,
  getBackupState,
  isBackupActive,
} from '$lib/utils/backup-status';
import { createMutation, createQuery } from '@tanstack/svelte-query';
import { isJobFinished, type JobTickEvent } from './job.service';
import { handleCreateBackup } from './repository.service';
import { gt, msg } from 'svelte-i18n-lingui';

export const getBackupPageActions = (
  repositoryId: string | undefined,
  onConfigure: () => void,
  t: typeof gt,
): Record<'Configure' | 'ViewRecoveryKey' | 'BackUpNow', ActionItem> => {
  const Configure: ActionItem = {
    title: t(msg`Configure`),
    icon: mdiCogOutline,
    onAction: onConfigure,
  };

  const ViewRecoveryKey: ActionItem = {
    title: t(msg`View recovery key`),
    icon: mdiKeyOutline,
    onAction: () => void modalManager.show(BackupsRecoveryKeyModal, {}),
  };

  const BackUpNow: ActionItem = {
    title: t(msg`Back up now`),
    icon: mdiCloudUploadOutline,
    onAction: () => void handleCreateBackup(repositoryId!),
    $if: () => typeof repositoryId === 'string',
  };

  return { Configure, ViewRecoveryKey, BackUpNow };
};

export const immichBackupStatusKeys = {
  all: ['immichBackupStatus'] as const,
};

const invalidateImmichBackupStatus = () =>
  void queryClient.invalidateQueries({
    queryKey: immichBackupStatusKeys.all,
  });

const updateImmichBackupStatus = (
  update: (data: ImmichBackupStatusDto) => ImmichBackupStatusDto,
) =>
  queryClient.setQueryData<ImmichBackupStatusDto>(
    immichBackupStatusKeys.all,
    (data) => data && update(data),
  );

export const useImmichBackupStatusEventHandler = () => ({
  onIntegrationUpdate: invalidateImmichBackupStatus,
  onBackendCreate: invalidateImmichBackupStatus,
  onRepositoryUpdate: invalidateImmichBackupStatus,
  onRepositoryDelete: invalidateImmichBackupStatus,
  onScheduleUpdate: invalidateImmichBackupStatus,
  onJobCreate: invalidateImmichBackupStatus,
  onJobUpdate: invalidateImmichBackupStatus,
  onReconnect: invalidateImmichBackupStatus,
  onJobTick({ data: { jobId, progress } }: JobTickEvent) {
    updateImmichBackupStatus((data) => {
      const backupState =
        data.repository?.backupState &&
        applyBackupJobTick(data.repository.backupState, jobId, progress);
      return backupState && backupState !== data.repository?.backupState
        ? { ...data, repository: { ...data.repository!, backupState } }
        : data;
    });
  },
});

type FinishedBackupKind = Exclude<BackupStateKind, 'running' | 'queued'>;

export type ImmichBackupStatus =
  | {
      kind:
        | 'loading'
        | 'signed-out'
        | 'offline'
        | 'missing'
        | 'paused'
        | 'unconfigured'
        | 'never';
    }
  | {
      kind: 'running';
      jobId: string;
      queued: boolean;
      progress?: JobProgressDto;
    }
  | {
      kind: Exclude<FinishedBackupKind, 'never'>;
      lastBackup: string;
      jobId?: string;
    };

const getActiveBackup = (
  data: ImmichBackupStatusDto,
): ImmichBackupStatus | undefined => {
  const backupState = data.repository?.backupState;
  if (backupState) {
    return isBackupActive(backupState) && backupState.jobId
      ? {
          kind: 'running',
          jobId: backupState.jobId,
          queued: backupState.state === 'queued',
          progress: backupState.progress,
        }
      : undefined;
  }

  const job = data.latestBackupJob;
  return job && !isJobFinished(job.status)
    ? { kind: 'running', jobId: job.id, queued: job.status === 'queued' }
    : undefined;
};

export const toImmichBackupStatus = (
  data: ImmichBackupStatusDto | undefined,
  loading: boolean,
): ImmichBackupStatus => {
  if (loading || !data) {
    return { kind: 'loading' };
  }

  if (data.backend?.signedOut) {
    return { kind: 'signed-out' };
  }

  if (data.backend?.isOnline === false) {
    return { kind: 'offline' };
  }

  if (data.repository?.backends?.primary.online === false) {
    return { kind: 'missing' };
  }

  const active = getActiveBackup(data);
  if (active) {
    return active;
  }

  const { state, last } = data.repository
    ? getBackupState(data.repository)
    : { state: 'never' as const, last: undefined };
  const kind = state as FinishedBackupKind;

  if (last && (kind === 'failed' || kind === 'warn')) {
    return { kind, lastBackup: last.at, jobId: last.jobId };
  }

  if (data.schedule?.paused) {
    return { kind: 'paused' };
  }

  if (last && kind !== 'never') {
    return { kind, lastBackup: last.at, jobId: last.jobId };
  }

  return { kind: data.repository ? 'never' : 'unconfigured' };
};

export const useImmichBackupStatus = () => {
  const query = createQuery(
    () => ({
      queryKey: immichBackupStatusKeys.all,
      queryFn: () => futoBackupsGetImmichBackupStatus(),
    }),
    () => queryClient,
  );

  return {
    get repository() {
      return query.data?.repository;
    },
    get schedule() {
      return query.data?.schedule;
    },
    get status() {
      return toImmichBackupStatus(query.data, query.isLoading);
    },
    get resticMissing() {
      return query.data?.resticAvailable === false;
    },
    get needsAttention() {
      const usingImmichDbDump =
        query.data?.databaseDumpWarningEnabled === true &&
        query.data.databaseDump?.enabled === true &&
        query.data.schedule !== undefined &&
        !query.data.schedule.paused &&
        query.data.databaseDumpWarningIgnored !== true;

      return usingImmichDbDump;
    },
  };
};

export const useConfigureImmichDatabaseDump = () =>
  createMutation(
    () => ({
      mutationFn: (dto: ConfigureImmichDatabaseDumpRequestDto) =>
        futoBackupsConfigureImmichDatabaseDump(dto),
      onSuccess: (_, dto) =>
        updateImmichBackupStatus((data) => ({
          ...data,
          databaseDump: data.databaseDump && { ...data.databaseDump, ...dto },
        })),
      onError: (error) =>
        handleError(error, gt`Failed to update Immich database dump settings`),
    }),
    () => queryClient,
  );

export const useIgnoreImmichDatabaseDumpWarning = () =>
  createMutation(
    () => ({
      mutationFn: () => futoBackupsIgnoreImmichDatabaseDumpWarning(),
      onSuccess: () =>
        updateImmichBackupStatus((data) => ({
          ...data,
          databaseDumpWarningIgnored: true,
        })),
      onError: (error) =>
        handleError(error, gt`Failed to ignore Immich database dump warning`),
    }),
    () => queryClient,
  );
