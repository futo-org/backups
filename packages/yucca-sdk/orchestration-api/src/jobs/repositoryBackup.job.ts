import { ResticBackupCommandCouldNotReadSourceDataError } from '@futo-org/restic-wrapper';
import { NotFoundException } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Job } from '../decorators.js';
import { JobName, TaskStatus } from '../enum.js';
import { type ResticKey, type ResticPlacement, toResticPassword } from '../repositories/config.repository.js';
import { JobRepository } from '../repositories/job.repository.js';
import { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import { RepositoryRepository } from '../repositories/repository.repository.js';
import { RepositoryIntegrationImmichRepository } from '../repositories/repositoryIntegrationImmich.repository.js';
import { RepositoryPathRepository } from '../repositories/repositoryPath.repository.js';
import { ResticRepository } from '../repositories/restic.repository.js';
import { RepositoryService } from '../services/repository.service.js';
import { TelemetryService } from '../services/telemetry.service.js';
import { assertWritable, getTaskStatus, ScopedExcludesUnsupportedError, TaskWarningsError } from '../utils/errors.js';
import { buildExcludeScopes, escapeGlob, hasExclusions, isWithin } from '../utils/exclude.js';
import { getSelectedImmichLibraries } from '../utils/immich.js';
import type { JobHandler } from '../utils/types.js';
import { JobContext } from './jobContext.js';

type RepositoryBackupData = {
  repositoryId: string;
  resumed?: boolean;
};

@Job({ name: JobName.RepositoryBackup })
export class RepositoryBackupJob implements JobHandler<RepositoryBackupData> {
  constructor(
    private readonly repositoryService: RepositoryService,
    private readonly repository: RepositoryRepository,
    private readonly repositoryPath: RepositoryPathRepository,
    private readonly repositoryIntegrationImmich: RepositoryIntegrationImmichRepository,
    private readonly moduleConfig: ModuleConfigRepository,
    private readonly restic: ResticRepository,
    private readonly jobs: JobRepository,
    private readonly telemetry: TelemetryService,
  ) {}

  async run({ repositoryId, resumed }: RepositoryBackupData, ctx: JobContext): Promise<void> {
    this.telemetry.submitStructuredLog('Running backup', {
      repositoryId,
      resumed,
    });

    if (resumed) {
      ctx.note('Resumed after interruption');
    }

    const repository = await this.repository.get(repositoryId);
    if (!repository) {
      throw new NotFoundException('Repository not found locally');
    }

    assertWritable(repository);

    const { backendId, remoteId, retentionPolicy, excludePaths, excludePatterns } = repository;
    const { backend } = await this.repositoryService.getBackendOrThrow(backendId);
    await backend.verifySession(ctx.signal);
    const { endpoint, key, placement, traffic } = await this.repositoryService.getResticParameters(repositoryId);
    if (traffic) {
      ctx.measureTransfer(() => traffic()?.uploadedBytes);
    }

    const paths = await this.repositoryPath.get(repositoryId);
    if (paths.length === 0) {
      throw new Error('Missing configuration paths');
    }

    const startTime = Date.now();

    if (backend.isMetricsCapable()) {
      backend.submitMetricBackupStart(remoteId);
    }

    let error;
    let pruneQueued = false;
    try {
      const warnings: Error[] = [];
      const tags = [];

      const { databaseHooks, statePath, cachePath, immichIntegration: immichState } = this.moduleConfig.get();
      const immichIntegration = await this.repositoryIntegrationImmich.get();
      const pathsIncludeState = paths.some((path) => isWithin(statePath, path));
      const dumpDatabase = repositoryId === immichIntegration?.id || pathsIncludeState;
      const libraries =
        repositoryId === immichIntegration?.id && immichState
          ? getSelectedImmichLibraries(immichIntegration.configuration.libraries, immichState.libraries).map(
              ({ importPaths, exclusionPatterns }) => ({ paths: importPaths, patterns: exclusionPatterns }),
            )
          : [];
      const scopedExcludes = await this.restic.supportsScopedExcludes();
      if (!scopedExcludes && hasExclusions({ excludePaths, excludePatterns })) {
        throw new ScopedExcludesUnsupportedError();
      }

      const excludeScopes = buildExcludeScopes({
        paths,
        excludePaths,
        excludePatterns,
        libraries,
        cachePath,
        includedStatePath: pathsIncludeState ? statePath : undefined,
        skipKnownDirectories: scopedExcludes,
      });
      const guard = process.env.YUCCA_SOURCE_GUARD;
      const checkSources = async (before: string) => {
        if (!guard) {
          return;
        }
        const { stdout } = await promisify(execFile)(
          guard,
          [
            'check-sources',
            statePath,
            repositoryId,
            before,
            ...excludePaths.flatMap((path) => ['--exclude', escapeGlob(path)]),
            ...paths,
          ],
          {
            signal: ctx.signal,
          },
        );
        const stamp = stdout.trim();
        if (!/^[a-f0-9]{64}$/.test(stamp)) {
          throw new Error('Could not verify backup sources');
        }
        return stamp;
      };
      const before = await checkSources('-');

      if (databaseHooks && dumpDatabase) {
        this.telemetry.submitStructuredLog('Creating database backup', {
          repositoryId,
        });

        try {
          const backupFileName = await databaseHooks.dump(ctx.signal);
          tags.push(`${databaseHooks.tagName}=${backupFileName}`);

          this.telemetry.submitStructuredLog('Created database backup', {
            repositoryId,
          });
        } catch (error) {
          this.telemetry.submitStructuredLog('Failed to create database backup', {
            repositoryId,
            error,
          });

          warnings.push(new Error(`Database dump failed: ${error}`, { cause: error }));
        }
      }

      await this.restic.unlockAll(endpoint, key, placement);
      const parent = await this.findParentSnapshot(repositoryId, endpoint, key, placement, ctx.signal);
      const previousBytes = parent?.totalBytes || undefined;
      if (previousBytes !== undefined) {
        ctx.expectTotalBytes(previousBytes);
      }

      let summary;
      try {
        summary = await this.restic.backup(
          endpoint,
          key,
          placement,
          paths,
          (event) => ctx.log(event),
          ctx.signal,
          tags,
          parent?.id,
          previousBytes !== undefined,
          excludeScopes,
        );
      } catch (backupError) {
        if (!(backupError instanceof ResticBackupCommandCouldNotReadSourceDataError)) {
          throw backupError;
        }

        warnings.push(backupError);
      }

      this.telemetry.submitStructuredLog('Finished backup to primary backend', {
        repositoryId,
        summary,
      });

      if (databaseHooks?.cleanup && dumpDatabase) {
        try {
          await databaseHooks.cleanup();
        } catch (error) {
          this.telemetry.submitStructuredLog('Failed to clean up database backups', {
            repositoryId,
            error,
          });

          warnings.push(new Error(`Database backup cleanup failed: ${error}`, { cause: error }));
        }
      }

      if (guard && before && warnings.length === 0) {
        await checkSources(before);
        if (!summary?.snapshot_id) {
          throw new Error('Cannot verify the backup summary. Keeping previous snapshots.');
        }
        await promisify(execFile)(
          guard,
          [
            'check-retention',
            statePath,
            repositoryId,
            JSON.stringify([excludePaths, excludePatterns, libraries]),
            summary.snapshot_id,
            cachePath ?? '',
            String(summary.total_files_processed),
            String(summary.total_bytes_processed),
            ...paths,
          ],
          {
            signal: ctx.signal,
            env: { ...process.env, RESTIC_REPOSITORY: endpoint, RESTIC_PASSWORD: toResticPassword(key) },
          },
        );
      }

      if (retentionPolicy && warnings.length === 0) {
        await this.jobs.queue({
          name: JobName.RepositoryPrune,
          data: { repositoryId, ...(guard && { afterSnapshot: summary?.snapshot_id }) },
        });
        pruneQueued = true;
      }

      if (warnings.length > 0) {
        throw new TaskWarningsError(warnings);
      }
    } catch (error_) {
      error = error_;
    }

    try {
      const lastBackupStatus = getTaskStatus(error);
      const lastBackupDuration = Date.now() - startTime;

      await this.repositoryService.updateLocalMetrics(repositoryId, {
        additionalMetrics: {
          lastBackup: new Date(),
          lastBackupStatus,
          lastBackupDuration,
        },
      });

      if (lastBackupStatus !== TaskStatus.Cancelled && lastBackupStatus !== TaskStatus.Incomplete && !pruneQueued) {
        await this.jobs.queue({ name: JobName.RepositorySyncMetrics, data: { repositoryId } });
      }

      this.telemetry.submitStructuredLog('Backup finished', {
        repositoryId,
        lastBackupStatus,
        error,
      });

      if (backend.isMetricsCapable()) {
        backend.submitMetricBackupEnd(remoteId, lastBackupStatus, lastBackupDuration);
      }
    } catch (finaliseError) {
      this.telemetry.submitStructuredLog('Failed to finalise backup', {
        repositoryId,
        error: finaliseError,
      });
    }

    if (error) {
      throw error;
    }
  }

  private async findParentSnapshot(
    repositoryId: string,
    endpoint: string,
    key: ResticKey,
    placement: ResticPlacement,
    signal: AbortSignal,
  ): Promise<{ id: string; totalBytes?: number } | undefined> {
    const last = await this.jobs.getLastBackup(repositoryId);
    if (!last) {
      return;
    }

    const { snapshotId, totalBytes } = last;
    try {
      const snapshots = await this.restic.snapshot(endpoint, key, placement, snapshotId, signal);
      if (snapshots.some(({ id }) => id === snapshotId)) {
        return { id: snapshotId, totalBytes };
      }

      this.telemetry.submitStructuredLog('Previous snapshot no longer exists, choosing the parent by paths', {
        repositoryId,
        snapshotId,
      });
    } catch (error) {
      signal.throwIfAborted();
      this.telemetry.submitStructuredLog('Failed to look up the previous snapshot, choosing the parent by paths', {
        repositoryId,
        snapshotId,
        error,
      });
    }
  }
}
