import type { JobDto } from '../dto/job.dto.js';
import { JobStatus } from '../enum.js';
import { isConnectivityError } from './connectivity.js';

const retryMinutes = [2, 5, 10, 15, 20];

export const nextUploadRetry = (errors: string[], attempt: number, now: number) => {
  const minutes = retryMinutes[attempt];
  if (
    !minutes ||
    !isConnectivityError(errors) ||
    errors.some((message) =>
      /permission denied|not permitted|unauthori[sz]ed|forbidden|quota|no space|bad password|authentication|certificate|\b(401|403|507)\b/i.test(
        message,
      ),
    )
  ) {
    return;
  }
  return new Date(now + minutes * 60_000).toISOString();
};

export const RESUME_BASE_DELAY_MS = 60_000;
export const RESUME_MAX_DELAY_MS = 60 * 60_000;
export const RESUME_HISTORY_LIMIT = 20;

// restic can go ten minutes between saves of the index of what it uploaded, so a run interrupted sooner may have left
// nothing for the next one to reuse, and a string of them points at a crash loop rather than restarts
const RESUME_PROGRESS_MS = 10 * 60_000;

const ranFor = ({ start, end }: Pick<JobDto, 'start' | 'end'>) =>
  start && end ? Date.parse(end) - Date.parse(start) : 0;

export const getResumeDelay = (history: Pick<JobDto, 'status' | 'start' | 'end'>[]) => {
  let stalled = 0;

  for (const job of history) {
    if (job.status !== JobStatus.Incomplete) {
      break;
    }

    if (!job.start) {
      continue;
    }

    if (ranFor(job) >= RESUME_PROGRESS_MS) {
      break;
    }

    stalled++;
  }

  return Math.min(RESUME_BASE_DELAY_MS * 2 ** stalled, RESUME_MAX_DELAY_MS);
};
