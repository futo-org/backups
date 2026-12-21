import type {
  JobDto,
  JobProgressDto,
  LocalRepositoryDto,
  RepositoryBackupStateDto,
  RepositoryMetricsDto,
} from '$lib/fetch-client';
import { formatBytes } from '$lib/utils/format';
import { getLocale } from '@immich/ui';
import { gt } from 'svelte-i18n-lingui';

export type BackupOutcome =
  'never' | 'complete' | 'warn' | 'incomplete' | 'failed' | 'cancelled';

export const getBackupOutcome = (
  metrics: RepositoryMetricsDto | undefined,
): BackupOutcome => {
  if (metrics?.lastBackupStatus === 'incomplete') {
    return 'incomplete';
  }

  if (!metrics?.lastBackup) {
    return 'never';
  }

  switch (metrics.lastBackupStatus) {
    case 'failed': {
      return 'failed';
    }
    case 'cancelled': {
      return 'cancelled';
    }
    case 'warn': {
      return 'warn';
    }
    default: {
      return 'complete';
    }
  }
};

export const getBackupState = ({
  metrics,
  backupState,
}: Pick<
  LocalRepositoryDto,
  'metrics' | 'backupState'
>): RepositoryBackupStateDto => {
  if (backupState) {
    return backupState;
  }

  const { lastBackup, lastBackupStatus, lastBackupDuration } = metrics;
  return {
    state: getBackupOutcome(metrics),
    lastSuccessfulBackup:
      metrics.lastSuccessfulBackup ??
      (lastBackupStatus === 'complete' ? (lastBackup ?? undefined) : undefined),
    last: lastBackup
      ? {
          status: lastBackupStatus ?? 'complete',
          at: lastBackup,
          duration: lastBackupDuration ?? undefined,
        }
      : undefined,
  };
};

export const isBackupActive = (state: RepositoryBackupStateDto) =>
  state.state === 'running' || state.state === 'queued';

export const applyBackupJobCreate = (
  state: RepositoryBackupStateDto,
  job: JobDto,
): RepositoryBackupStateDto =>
  job.name === 'repository-backup' && !isBackupActive(state)
    ? {
        state: 'queued',
        jobId: job.id,
        since: job.queuedAt,
        last: state.last,
        lastSuccessfulBackup: state.lastSuccessfulBackup,
      }
    : state;

export const applyBackupJobUpdate = (
  state: RepositoryBackupStateDto,
  jobId: string,
  job: Partial<JobDto>,
  now = new Date(),
): RepositoryBackupStateDto => {
  if (!job.status || job.status === 'queued') {
    return state;
  }

  if (state.jobId !== jobId) {
    return job.name === 'repository-backup' && job.status === 'running'
      ? {
          state: 'running',
          jobId,
          since: job.start,
          last: state.last,
          lastSuccessfulBackup: state.lastSuccessfulBackup,
        }
      : state;
  }

  if (job.status === 'running') {
    return { ...state, state: 'running', since: job.start ?? state.since };
  }

  if (state.state !== 'running') {
    return {
      state: state.last?.status ?? 'never',
      last: state.last,
      lastSuccessfulBackup: state.lastSuccessfulBackup,
    };
  }

  const at = job.end ?? now.toISOString();
  const last = {
    jobId,
    status: job.status,
    at,
    duration: state.since
      ? Date.parse(at) - Date.parse(state.since)
      : undefined,
  };
  return {
    state: job.status,
    last,
    lastSuccessfulBackup:
      job.status === 'complete' ? at : state.lastSuccessfulBackup,
  };
};

export const shouldRefetchBackupState = (
  state: RepositoryBackupStateDto,
  jobId: string,
  job: Partial<JobDto>,
) => {
  if (!job.status || job.status === 'queued') {
    return false;
  }

  if (state.jobId === jobId) {
    return job.status !== 'running';
  }

  return job.name === 'repository-backup';
};

export const applyBackupJobTick = (
  state: RepositoryBackupStateDto,
  jobId: string,
  progress: JobProgressDto,
): RepositoryBackupStateDto =>
  state.jobId === jobId && state.state === 'running'
    ? { ...state, progress }
    : state;

const formatMegabits = (bytesPerSecond: number) => {
  const megabits = (bytesPerSecond * 8) / 1_000_000;
  return new Intl.NumberFormat(getLocale(), {
    maximumFractionDigits: megabits < 10 ? 1 : 0,
  }).format(megabits);
};

export const formatSpeed = (progress: JobProgressDto | undefined) =>
  progress?.bytesPerSecond === undefined || progress.scanning
    ? undefined
    : gt({
        message: '{speed} Mbps',
        comment: 'Upload speed in megabits per second, for example 120 Mbps',
        values: { speed: formatMegabits(progress.bytesPerSecond) },
      });

export const formatTransferred = (progress: JobProgressDto | undefined) => {
  if (progress?.bytesDone === undefined || progress.scanning) {
    return;
  }

  if (progress.totalBytes === undefined) {
    return formatBytes(progress.bytesDone, getLocale());
  }

  return gt({
    message: '{done} of {total}',
    comment: 'Bytes uploaded out of the total, for example 1.2 GB of 4.8 GB',
    values: {
      done: formatBytes(progress.bytesDone, getLocale()),
      total: formatBytes(progress.totalBytes, getLocale()),
    },
  });
};

export const formatPercent = (progress: JobProgressDto | undefined) =>
  progress && !progress.scanning
    ? `${Math.round(progress.percentDone * 100)}%`
    : undefined;

export const getRunningBadgeText = (progress: JobProgressDto | undefined) => {
  if (!progress) {
    return gt`Running`;
  }

  if (progress.scanning) {
    return gt`Running · Scanning files`;
  }

  const running = gt({
    message: 'Running {percent}',
    values: { percent: formatPercent(progress) },
  });
  const speed = formatSpeed(progress);
  return speed ? `${running} · ${speed}` : running;
};
