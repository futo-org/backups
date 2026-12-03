import type { JobDto } from '../dto/job.dto.js';
import type { BackupRunDto, RepositoryBackupStateDto, RepositoryMetricsDto } from '../dto/repository.dto.js';
import { JobStatus } from '../enum.js';

export type BackupJobs = {
  active?: JobDto;
  lastFinished?: JobDto;
};

const runStatuses: Partial<Record<JobStatus, BackupRunDto['status']>> = {
  [JobStatus.Complete]: 'complete',
  [JobStatus.Warn]: 'warn',
  [JobStatus.Failed]: 'failed',
  [JobStatus.Cancelled]: 'cancelled',
  [JobStatus.Incomplete]: 'incomplete',
};

const toRunFromJob = (job: JobDto | undefined): BackupRunDto | undefined => {
  const status = job && runStatuses[job.status];
  if (!job?.start || !status) {
    return;
  }

  const at = job.end ?? job.start;
  return { jobId: job.id, status, at, duration: Date.parse(at) - Date.parse(job.start) };
};

const toRunFromMetrics = ({
  lastBackup,
  lastBackupStatus,
  lastBackupDuration,
}: RepositoryMetricsDto): BackupRunDto | undefined =>
  lastBackup
    ? { status: lastBackupStatus ?? 'complete', at: lastBackup, duration: lastBackupDuration ?? undefined }
    : undefined;

const newest = (a: BackupRunDto | undefined, b: BackupRunDto | undefined) =>
  !a || (b && Date.parse(b.at) > Date.parse(a.at)) ? b : a;

export const deriveBackupState = (
  { active, lastFinished }: BackupJobs,
  metrics: RepositoryMetricsDto,
): RepositoryBackupStateDto => {
  const last = newest(toRunFromJob(lastFinished), toRunFromMetrics(metrics));

  if (active?.status === JobStatus.Running) {
    return { state: 'running', jobId: active.id, since: active.start, progress: active.progress, last };
  }

  if (active?.status === JobStatus.Queued) {
    return { state: 'queued', jobId: active.id, since: active.queuedAt, last };
  }

  return { state: last?.status ?? 'never', last };
};
