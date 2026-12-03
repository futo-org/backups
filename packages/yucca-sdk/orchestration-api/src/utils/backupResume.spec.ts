import { JobStatus } from '../enum.js';
import { getResumeDelay, RESUME_BASE_DELAY_MS, RESUME_MAX_DELAY_MS } from './backupResume.js';

const minutes = (count: number) => count * 60_000;

const run = (status: JobStatus, durationMs?: number) => {
  if (durationMs === undefined) {
    return { status };
  }

  const start = new Date(Date.UTC(2026, 11, 1));
  return { status, start: start.toISOString(), end: new Date(+start + durationMs).toISOString() };
};

describe(getResumeDelay.name, () => {
  it('resumes after the base delay when the interrupted run had been making progress', () => {
    expect(getResumeDelay([run(JobStatus.Incomplete, minutes(23 * 60)), run(JobStatus.Incomplete, minutes(90))])).toBe(
      RESUME_BASE_DELAY_MS,
    );
  });

  it('doubles the delay for every run in a row that was interrupted before restic saved its progress', () => {
    expect(getResumeDelay([run(JobStatus.Incomplete, minutes(1)), run(JobStatus.Complete, minutes(30))])).toBe(
      RESUME_BASE_DELAY_MS * 2,
    );
    expect(
      getResumeDelay([
        run(JobStatus.Incomplete, minutes(1)),
        run(JobStatus.Incomplete, minutes(2)),
        run(JobStatus.Incomplete, minutes(9)),
        run(JobStatus.Incomplete, minutes(600)),
        run(JobStatus.Incomplete, minutes(1)),
      ]),
    ).toBe(RESUME_BASE_DELAY_MS * 8);
  });

  it('caps the delay so a crash loop still retries hourly', () => {
    expect(getResumeDelay(Array.from({ length: 20 }, () => run(JobStatus.Incomplete, minutes(1))))).toBe(
      RESUME_MAX_DELAY_MS,
    );
  });

  it('neither counts nor resets on runs that were interrupted before they started', () => {
    expect(
      getResumeDelay([
        run(JobStatus.Incomplete),
        run(JobStatus.Incomplete, minutes(1)),
        run(JobStatus.Incomplete),
        run(JobStatus.Incomplete, minutes(1)),
        run(JobStatus.Failed, minutes(1)),
      ]),
    ).toBe(RESUME_BASE_DELAY_MS * 4);
  });

  it('counts an interrupted run without an end as one that made no progress', () => {
    expect(getResumeDelay([{ status: JobStatus.Incomplete, start: new Date().toISOString() }])).toBe(
      RESUME_BASE_DELAY_MS * 2,
    );
  });
});
