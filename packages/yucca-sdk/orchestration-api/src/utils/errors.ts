import {
  type ErrorMessage,
  ResticBackupCommandCouldNotReadSourceDataError,
  TryParseError,
} from '@futo-org/restic-wrapper';
import { BadRequestException, ConflictException, HttpException, ServiceUnavailableException } from '@nestjs/common';
import { JobStatus, TaskStatus } from '../enum.js';

export const RESTIC_NOT_FOUND_MESSAGE =
  'restic was not found on PATH. Your Immich image does not include it; use the official Immich image or the FUTO Backups standalone container.';

export class ResticNotFoundError extends ServiceUnavailableException {
  constructor() {
    super(RESTIC_NOT_FOUND_MESSAGE);
  }
}

export function explainMissingRestic(error: unknown): never {
  const { code, path } = (error ?? {}) as { code?: unknown; path?: unknown };
  if (code === 'ENOENT' && path === 'restic') {
    throw new ResticNotFoundError();
  }

  throw error;
}

export class RestoreOnlyRepositoryError extends BadRequestException {
  constructor() {
    super('This repository is restore-only');
  }
}

export function assertWritable(repository: { restoreOnly: boolean }) {
  if (repository.restoreOnly) {
    throw new RestoreOnlyRepositoryError();
  }
}

export class ScopedExcludesUnsupportedError extends BadRequestException {
  constructor() {
    super(
      'Excluding files and folders needs the FUTO build of restic, which this installation does not have. Remove the exclusions or use the FUTO Backups standalone container.',
    );
  }
}

export class TaskCancelledError extends Error {
  constructor() {
    super('Cancelled by user action');
  }
}

export class LeadershipLostError extends Error {
  constructor() {
    super('Interrupted because this instance stopped being the leader');
  }
}

export class ShutdownInterruptedError extends Error {
  constructor() {
    super('Interrupted because the server shut down');
  }
}

const isInterruption = (error: unknown) =>
  error instanceof LeadershipLostError || error instanceof ShutdownInterruptedError;

export class TaskWarningsError extends AggregateError {
  constructor(errors: Error[]) {
    super(errors, 'Task finished with warnings');
  }
}

export function isNotFoundError(error: unknown) {
  return (error as { status?: number } | undefined)?.status === 404;
}

export function isUnauthorizedError(error: unknown) {
  return (error as { status?: number } | undefined)?.status === 401;
}

export class CloudSignedOutError extends ConflictException {
  constructor() {
    super('Signed out of FUTO Backups; log in again to resume backups');
  }
}

export function explainUpstreamError(error: unknown): never {
  const { status, data } = (error ?? {}) as { status?: unknown; data?: { message?: unknown } };
  if (typeof status === 'number' && status >= 400 && status < 500 && typeof data?.message === 'string') {
    throw new HttpException(data.message, status);
  }

  throw error;
}

export function getTaskStatus(error?: unknown): TaskStatus {
  if (!error) {
    return TaskStatus.Complete;
  }

  if (error instanceof TaskCancelledError) {
    return TaskStatus.Cancelled;
  }

  if (isInterruption(error)) {
    return TaskStatus.Incomplete;
  }

  if (error instanceof ResticBackupCommandCouldNotReadSourceDataError || error instanceof TaskWarningsError) {
    return TaskStatus.Warn;
  }

  return TaskStatus.Failed;
}

export function getJobStatus(error?: unknown): JobStatus {
  if (!error) {
    return JobStatus.Complete;
  }

  if (error instanceof TaskCancelledError) {
    return JobStatus.Cancelled;
  }

  if (isInterruption(error)) {
    return JobStatus.Incomplete;
  }

  if (error instanceof ResticBackupCommandCouldNotReadSourceDataError || error instanceof TaskWarningsError) {
    return JobStatus.Warn;
  }

  return JobStatus.Failed;
}

export function writeError(log: (event: ErrorMessage) => void, error: unknown) {
  if (error instanceof AggregateError) {
    for (const innerError of error.errors) {
      writeError(log, innerError);
    }

    return;
  }

  const events =
    error instanceof TryParseError && Array.isArray(error.error)
      ? error.error
      : [{ message_type: 'error' as const, error: { message: `${error}` } }];

  for (const event of events) {
    log(event);
  }
}
