import { jest } from '@jest/globals';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { newResticRepositoryMock } from '../../test/mocks.js';
import { JobName } from '../enum.js';
import {
  CloudSignedOutError,
  RestoreOnlyRepositoryError,
  ScopedExcludesUnsupportedError,
  TaskCancelledError,
} from '../utils/errors.js';
import { JobContext } from './jobContext.js';
import { RepositoryBackupJob } from './repositoryBackup.job.js';

const readLog = (context: JobContext) =>
  String((context.logWriter as PassThrough).read() ?? '')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);

describe(RepositoryBackupJob.name, () => {
  const resticParameters = {
    endpoint: 'rest:https://example.com/repository',
    key: new Uint8Array([1, 2, 3]),
    placement: { siteCode: null, storageClusterCode: null },
  };

  const makeJob = (lastSnapshotId?: string, signal = new AbortController().signal, lastTotalBytes?: number) => {
    const backend = {
      isMetricsCapable: () => false,
      verifySession: jest.fn<() => Promise<void>>().mockResolvedValue(),
    };
    const repositoryService = {
      getBackendOrThrow: jest.fn<() => Promise<object>>().mockResolvedValue({ backend }),
      getResticParameters: jest.fn<() => Promise<typeof resticParameters>>().mockResolvedValue(resticParameters),
      updateLocalMetrics: jest.fn<() => Promise<void>>().mockResolvedValue(),
    };
    const repositories = {
      get: jest.fn<() => Promise<object>>().mockResolvedValue({
        id: 'repository-1',
        backendId: 'backend-1',
        remoteId: 'remote-1',
        retentionPolicy: null,
        excludePaths: [],
        excludePatterns: [],
      }),
    };
    const repositoryPaths = { get: jest.fn<() => Promise<string[]>>().mockResolvedValue(['/data']) };
    const immichIntegration = { get: jest.fn<() => Promise<object | undefined>>().mockResolvedValue(undefined) };
    const moduleConfig = { get: jest.fn<() => object>().mockReturnValue({ statePath: '/state' }) };
    const restic = newResticRepositoryMock();
    const jobs = {
      queue: jest.fn(),
      getLastBackup: jest
        .fn<() => Promise<{ snapshotId: string; totalBytes?: number } | undefined>>()
        .mockResolvedValue(lastSnapshotId ? { snapshotId: lastSnapshotId, totalBytes: lastTotalBytes } : undefined),
    };
    const telemetry = { submitStructuredLog: jest.fn() };
    const context = new JobContext(signal, new PassThrough());

    return {
      job: new RepositoryBackupJob(
        repositoryService as never,
        repositories as never,
        repositoryPaths as never,
        immichIntegration as never,
        moduleConfig as never,
        restic as never,
        jobs as never,
        telemetry as never,
      ),
      restic,
      jobs,
      context,
      repositories,
      immichIntegration,
      moduleConfig,
      backend,
      repositoryService,
    };
  };

  it('does not expire earlier backups when the source changes during upload', async () => {
    const { job, jobs, restic, context, repositories } = makeJob();
    repositories.get.mockResolvedValue({
      id: 'repository-1',
      backendId: 'backend-1',
      remoteId: 'remote-1',
      retentionPolicy: { keepDaily: 1 },
      excludePaths: [],
      excludePatterns: [],
    });
    const folder = await mkdtemp(join(tmpdir(), 'source-check-'));
    const helper = join(folder, 'check');
    const previous = process.env.YUCCA_SOURCE_GUARD;
    try {
      await writeFile(
        helper,
        '#!/bin/sh\nif [ "$4" = "-" ]; then printf "%064d" 0; else echo "source changed" >&2; exit 1; fi\n',
        { mode: 0o700 },
      );
      process.env.YUCCA_SOURCE_GUARD = helper;
      await expect(job.run({ repositoryId: 'repository-1' }, context)).rejects.toThrow('source changed');
      expect(restic.backup).toHaveBeenCalledTimes(1);
      expect(jobs.queue).not.toHaveBeenCalledWith(expect.objectContaining({ name: JobName.RepositoryPrune }));
    } finally {
      if (previous === undefined) {
        delete process.env.YUCCA_SOURCE_GUARD;
      } else {
        process.env.YUCCA_SOURCE_GUARD = previous;
      }
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('refuses to start a backup once FUTO Backups has signed this server out', async () => {
    const { job, restic, context, backend, repositoryService } = makeJob();
    backend.verifySession.mockRejectedValue(new CloudSignedOutError());

    await expect(job.run({ repositoryId: 'repository-1' }, context)).rejects.toThrow(CloudSignedOutError);

    expect(repositoryService.getResticParameters).not.toHaveBeenCalled();
    expect(restic.backup).not.toHaveBeenCalled();
  });

  it('refuses to back up a restore-only repository that was queued before it became one', async () => {
    const { job, restic, context, repositories } = makeJob();
    repositories.get.mockResolvedValue({ id: 'repository-1', restoreOnly: true });

    await expect(job.run({ repositoryId: 'repository-1' }, context)).rejects.toThrow(RestoreOnlyRepositoryError);
    expect(restic.backup).not.toHaveBeenCalled();
  });

  it('notes in its log that a resumed backup picks up after an interruption', async () => {
    const { job, context } = makeJob();

    await job.run({ repositoryId: 'repository-1', resumed: true }, context);

    expect(readLog(context)).toContainEqual({ message_type: 'note', message: 'Resumed after interruption' });
  });

  it('notes nothing for a backup that was not resumed', async () => {
    const { job, context } = makeJob();

    await job.run({ repositoryId: 'repository-1' }, context);

    expect(readLog(context)).not.toContainEqual(expect.objectContaining({ message_type: 'note' }));
  });

  it('passes the snapshot of the previous backup as the parent while it still exists', async () => {
    const { job, restic, context } = makeJob('snapshot-1');
    restic.snapshot.mockResolvedValue([{ id: 'snapshot-1' }] as never);

    await job.run({ repositoryId: 'repository-1' }, context);

    expect(restic.snapshot).toHaveBeenCalledWith(
      resticParameters.endpoint,
      resticParameters.key,
      resticParameters.placement,
      'snapshot-1',
      context.signal,
    );
    expect(restic.backup.mock.calls[0][7]).toBe('snapshot-1');
  });

  it('expects the size of the previous backup so restic can skip its scan', async () => {
    const { job, restic, context } = makeJob('snapshot-1', undefined, 5_000_000);
    restic.snapshot.mockResolvedValue([{ id: 'snapshot-1' }] as never);
    const expectTotalBytes = jest.spyOn(context, 'expectTotalBytes');

    await job.run({ repositoryId: 'repository-1' }, context);

    expect(expectTotalBytes).toHaveBeenCalledWith(5_000_000);
    expect(restic.backup.mock.calls[0][8]).toBe(true);
  });

  it('lets restic scan when the previous backup recorded no size', async () => {
    const { job, restic, context } = makeJob('snapshot-1');
    restic.snapshot.mockResolvedValue([{ id: 'snapshot-1' }] as never);
    const expectTotalBytes = jest.spyOn(context, 'expectTotalBytes');

    await job.run({ repositoryId: 'repository-1' }, context);

    expect(expectTotalBytes).not.toHaveBeenCalled();
    expect(restic.backup.mock.calls[0][8]).toBe(false);
  });

  it('lets restic scan when the previous backup was empty', async () => {
    const { job, restic, context } = makeJob('snapshot-1', undefined, 0);
    restic.snapshot.mockResolvedValue([{ id: 'snapshot-1' }] as never);
    const expectTotalBytes = jest.spyOn(context, 'expectTotalBytes');

    await job.run({ repositoryId: 'repository-1' }, context);

    expect(expectTotalBytes).not.toHaveBeenCalled();
    expect(restic.backup.mock.calls[0][8]).toBe(false);
  });

  it('leaves the parent to restic when the previous snapshot no longer exists', async () => {
    const { job, restic, context } = makeJob('snapshot-1', undefined, 5_000_000);
    restic.snapshot.mockResolvedValue([]);

    await job.run({ repositoryId: 'repository-1' }, context);

    expect(restic.backup.mock.calls[0][7]).toBeUndefined();
    expect(restic.backup.mock.calls[0][8]).toBe(false);
  });

  it('still backs up when the previous snapshot cannot be looked up', async () => {
    const { job, restic, context } = makeJob('snapshot-1');
    restic.snapshot.mockRejectedValue(new Error('repository unreachable'));

    await job.run({ repositoryId: 'repository-1' }, context);

    expect(restic.backup).toHaveBeenCalledTimes(1);
    expect(restic.backup.mock.calls[0][7]).toBeUndefined();
  });

  it('stops without backing up when cancelled during the parent lookup', async () => {
    const controller = new AbortController();
    const { job, restic, context } = makeJob('snapshot-1', controller.signal);
    const lookupStarted = Promise.withResolvers<void>();
    restic.snapshot.mockImplementation(
      (...args: unknown[]) =>
        new Promise((_, reject) => {
          const signal = args[4] as AbortSignal;
          signal.addEventListener('abort', () => reject(new Error('restic was killed')), { once: true });
          lookupStarted.resolve();
        }) as never,
    );

    const run = job.run({ repositoryId: 'repository-1' }, context);
    await lookupStarted.promise;
    controller.abort(new TaskCancelledError());

    await expect(run).rejects.toBeInstanceOf(TaskCancelledError);
    expect(restic.backup).not.toHaveBeenCalled();
  });

  it('does not look for a parent before the first backup', async () => {
    const { job, restic, context } = makeJob();

    await job.run({ repositoryId: 'repository-1' }, context);

    expect(restic.snapshot).not.toHaveBeenCalled();
    expect(restic.backup.mock.calls[0][7]).toBeUndefined();
  });

  const immichLibraries = {
    statePath: '/state',
    immichIntegration: {
      libraries: [
        { id: 'library-1', importPaths: ['/photos'], exclusionPatterns: ['**/@eaDir/**'] },
        { id: 'library-2', importPaths: ['/scans'], exclusionPatterns: ['**/*.pdf'] },
      ],
    },
  };

  it('excludes what the exclusion patterns of each library the Immich integration backs up match', async () => {
    const { job, restic, context, immichIntegration, moduleConfig } = makeJob();
    immichIntegration.get.mockResolvedValue({ id: 'repository-1', configuration: { libraries: ['library-1'] } });
    moduleConfig.get.mockReturnValue(immichLibraries);

    await job.run({ repositoryId: 'repository-1' }, context);

    expect(restic.backup.mock.calls[0][9]).toEqual(
      expect.arrayContaining([{ paths: ['/photos'], patterns: expect.arrayContaining(['**/@eaDir/**']) }]),
    );
    expect(restic.backup.mock.calls[0][9]).not.toContainEqual(
      expect.objectContaining({ patterns: expect.arrayContaining(['**/*.pdf']) }),
    );
  });

  it('applies no Immich library exclusions to repositories outside the Immich integration', async () => {
    const { job, restic, context, immichIntegration, moduleConfig } = makeJob();
    immichIntegration.get.mockResolvedValue({ id: 'repository-2', configuration: { libraries: ['all'] } });
    moduleConfig.get.mockReturnValue(immichLibraries);
    restic.supportsScopedExcludes.mockResolvedValue(false);

    await job.run({ repositoryId: 'repository-1' }, context);

    expect(restic.backup.mock.calls[0][9]).toEqual([]);
  });

  const withExclusions = (repositories: ReturnType<typeof makeJob>['repositories']) =>
    repositories.get.mockResolvedValue({
      id: 'repository-1',
      backendId: 'backend-1',
      remoteId: 'remote-1',
      retentionPolicy: null,
      excludePaths: ['/data/tmp'],
      excludePatterns: ['node_modules'],
    });

  it('excludes the paths and patterns configured on the backup', async () => {
    const { job, restic, context, repositories } = makeJob();
    withExclusions(repositories);

    await job.run({ repositoryId: 'repository-1' }, context);

    expect(restic.backup.mock.calls[0][9]).toEqual([
      { paths: ['/data'], patterns: expect.arrayContaining(['/data/tmp', '**/node_modules']) },
    ]);
  });

  it('fails without running restic when it cannot apply the configured exclusions', async () => {
    const { job, restic, context, repositories } = makeJob();
    withExclusions(repositories);
    restic.supportsScopedExcludes.mockResolvedValue(false);

    await expect(job.run({ repositoryId: 'repository-1' }, context)).rejects.toThrow(ScopedExcludesUnsupportedError);

    expect(restic.backup).not.toHaveBeenCalled();
  });

  it('skips the caches of other backups and its own when restic can scope exclusions', async () => {
    const { job, restic, context, moduleConfig } = makeJob();
    moduleConfig.get.mockReturnValue({ statePath: '/state', cachePath: '/cache' });

    await job.run({ repositoryId: 'repository-1' }, context);

    expect(restic.backup.mock.calls[0][9]).toEqual([
      { paths: ['/data'], patterns: expect.arrayContaining(['**/restic-cache', '**/.yucca', '/cache']) },
    ]);
  });

  it('keeps its own state when the backup includes it', async () => {
    const { job, restic, context, moduleConfig } = makeJob();
    moduleConfig.get.mockReturnValue({ statePath: '/data/.yucca' });

    await job.run({ repositoryId: 'repository-1' }, context);

    expect(restic.backup.mock.calls[0][9]).toEqual([
      { paths: ['/data'], patterns: expect.not.arrayContaining(['**/.yucca']) },
    ]);
  });
});
