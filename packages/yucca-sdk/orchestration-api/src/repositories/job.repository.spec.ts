import { Reflector } from '@nestjs/core';
import { Kysely } from 'kysely';
import { PGliteDialect } from 'kysely-pglite-dialect';
import { Writable } from 'node:stream';
import { createPGlite } from '../bin/pglite.js';
import { Job } from '../decorators.js';
import { JobName, JobStatus } from '../enum.js';
import type { GatewayEvent } from '../events/events.gateway.js';
import type { JobContext } from '../jobs/jobContext.js';
import type { DB } from '../schema/index.js';
import { DatabaseRepository } from './database.repository.js';
import { JobRepository } from './job.repository.js';
import { LoggingRepository } from './logging.repository.js';
import { StorageRepository } from './storage.repository.js';
import { SupportContextRepository } from './supportContext.repository.js';

@Job({ name: JobName.RepositorySnapshotForget })
class SnapshotForgetJob {
  async run() {}
}

@Job({ name: JobName.RepositorySnapshotForget })
class OtherSnapshotForgetJob {
  async run() {}
}

@Job({ name: JobName.RepositorySyncMetrics })
class SyncMetricsJob {
  async run() {}
}

@Job({ name: JobName.RepositoryPrune })
class PruneJob {
  async run() {}
}

@Job({ name: JobName.RepositoryBackup })
class BackupJob {
  async run() {}
}

@Job({ name: JobName.RepositoryRestore })
class RestoreJob {
  async run() {}
}

@Job({ name: JobName.RepositoryRestoreFromPoint })
class RestoreFromPointJob {
  async run() {}
}

class PlainService {}

const makeRepository = (metatypes: Array<new () => object>) => {
  const discovery = {
    getProviders: () => metatypes.map((metatype) => ({ metatype, instance: new metatype() })),
  };

  const logger = { setContext: () => {} };

  return new JobRepository(
    {} as never,
    discovery as never,
    new Reflector(),
    {} as never,
    {} as never,
    {} as never,
    logger as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
};

describe(JobRepository.name, () => {
  it('registers a handler for every job name', () => {
    const repository = makeRepository([
      SnapshotForgetJob,
      SyncMetricsJob,
      PruneJob,
      BackupJob,
      RestoreJob,
      RestoreFromPointJob,
      PlainService,
    ]);

    expect(() => repository.onModuleInit()).not.toThrow();
  });

  it('fails when a job name has no handler', () => {
    const repository = makeRepository([
      SyncMetricsJob,
      PruneJob,
      BackupJob,
      RestoreJob,
      RestoreFromPointJob,
      PlainService,
    ]);

    expect(() => repository.onModuleInit()).toThrow('Failed to find job handler for repository-snapshot-forget');
  });

  it('fails when two handlers claim the same job name', () => {
    const repository = makeRepository([
      SnapshotForgetJob,
      OtherSnapshotForgetJob,
      SyncMetricsJob,
      PruneJob,
      BackupJob,
      RestoreJob,
      RestoreFromPointJob,
    ]);

    expect(() => repository.onModuleInit()).toThrow(
      'Failed to add job handler for OtherSnapshotForgetJob, repository-snapshot-forget is already handled by SnapshotForgetJob',
    );
  });
});

const backups = {
  active: new Set<string>(),
  started: [] as string[],
  mostAtOnce: 0,
  gates: new Map<string, PromiseWithResolvers<void>>(),
  gate(repositoryId: string) {
    let gate = this.gates.get(repositoryId);
    if (!gate) {
      gate = Promise.withResolvers<void>();
      this.gates.set(repositoryId, gate);
    }

    return gate;
  },
  reset() {
    this.active.clear();
    this.started = [];
    this.mostAtOnce = 0;
    this.gates.clear();
  },
};

@Job({ name: JobName.RepositoryBackup })
class GatedBackupJob {
  async run({ repositoryId }: { repositoryId: string }, ctx: JobContext) {
    backups.active.add(repositoryId);
    backups.started.push(repositoryId);
    backups.mostAtOnce = Math.max(backups.mostAtOnce, backups.active.size);
    ctx.progress = { percentDone: backups.started.length / 10, currentFiles: [repositoryId] };
    const gate = backups.gate(repositoryId);

    try {
      await new Promise<void>((resolve, reject) => {
        gate.promise.then(resolve, reject);
        ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason as Error), { once: true });
      });
    } finally {
      backups.active.delete(repositoryId);
      backups.gates.delete(repositoryId);
    }
  }
}

const until = async (predicate: () => boolean) => {
  const deadline = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

const backup = (repositoryId: string) => ({ name: JobName.RepositoryBackup, data: { repositoryId } }) as const;

const finish = (repositoryId: string) => backups.gate(repositoryId).resolve();

describe('running jobs', () => {
  let db: Kysely<DB>;
  let jobs: JobRepository;
  let events: GatewayEvent[];

  const statusOf = async (id: string) => {
    const { status } = await db
      .selectFrom('futo_backups_jobs')
      .select('status')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    return status;
  };

  beforeAll(async () => {
    db = new Kysely<DB>({ dialect: new PGliteDialect(await createPGlite()) });
    await new DatabaseRepository(db, new StorageRepository(), LoggingRepository.create()).runMigrations();
  }, 30_000);

  beforeEach(async () => {
    await db.deleteFrom('futo_backups_jobs').execute();
    backups.reset();
    events = [];

    const metatypes = [SnapshotForgetJob, SyncMetricsJob, PruneJob, GatedBackupJob, RestoreJob, RestoreFromPointJob];
    jobs = new JobRepository(
      db,
      { getProviders: () => metatypes.map((metatype) => ({ metatype, instance: new metatype() })) } as never,
      new Reflector(),
      { hasLock: () => true, get: () => ({ statePath: '/state' }) } as never,
      {
        mkdir: () => Promise.resolve(),
        createWriteStream: () => new Writable({ write: (_chunk, _encoding, done) => done() }),
      } as never,
      { publish: (event: GatewayEvent) => events.push(event) } as never,
      LoggingRepository.create(),
      {} as never,
      { begin: () => Promise.resolve() } as never,
      new SupportContextRepository(),
      {} as never,
    );
    jobs.onModuleInit();
  });

  afterEach(async () => {
    await jobs.beforeApplicationShutdown();
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('runs jobs queued one by one, one at a time in queue order', async () => {
    const [first, second] = await jobs.queueAll([backup('a'), backup('b')]);
    await until(() => backups.started.length === 1);

    await expect(statusOf(second)).resolves.toBe(JobStatus.Queued);

    finish('a');
    await jobs.wait(first);
    await until(() => backups.started.length === 2);
    finish('b');
    await jobs.wait(second);

    expect(backups.started).toEqual(['a', 'b']);
    expect(backups.mostAtOnce).toBe(1);
  });

  it('starts the jobs of a concurrent batch together and the next job only once all of them finished', async () => {
    const [first, second] = await jobs.queueAll([backup('a'), backup('b')], { concurrent: true });
    const later = await jobs.queue(backup('c'));
    await until(() => backups.started.length === 2);

    expect(backups.started).toEqual(['a', 'b']);
    finish('a');
    await jobs.wait(first);
    await expect(statusOf(later)).resolves.toBe(JobStatus.Queued);

    finish('b');
    await jobs.wait(second);
    await until(() => backups.started.length === 3);
    finish('c');
    await jobs.wait(later);

    expect(backups.mostAtOnce).toBe(2);
  });

  it('keeps two jobs of one repository apart even within a batch', async () => {
    const [first, again, other] = await jobs.queueAll([backup('a'), backup('a'), backup('b')], { concurrent: true });
    await until(() => backups.started.length === 2);

    expect(backups.started).toEqual(['a', 'b']);
    await expect(statusOf(again)).resolves.toBe(JobStatus.Queued);

    finish('a');
    finish('b');
    await Promise.all([jobs.wait(first), jobs.wait(other)]);
    await until(() => backups.started.length === 3);
    finish('a');
    await jobs.wait(again);

    expect(backups.started).toEqual(['a', 'b', 'a']);
  });

  it('settles every job of a batch on its own when one of them fails', async () => {
    const [failing, passing] = await jobs.queueAll([backup('a'), backup('b')], { concurrent: true });
    await until(() => backups.started.length === 2);

    backups.gate('a').reject(new Error('restic backup failed'));
    await expect(jobs.wait(failing)).rejects.toThrow('restic backup failed');
    expect(backups.active).toEqual(new Set(['b']));

    finish('b');
    await expect(jobs.wait(passing)).resolves.toMatchObject({ status: JobStatus.Complete });
  });

  it('cancels one job of a batch and leaves the others running', async () => {
    const [cancelled, kept] = await jobs.queueAll([backup('a'), backup('b')], { concurrent: true });
    await until(() => backups.started.length === 2);

    await jobs.cancel(cancelled);

    await expect(jobs.wait(cancelled)).rejects.toThrow('Cancelled by user action');
    await expect(statusOf(cancelled)).resolves.toBe(JobStatus.Cancelled);
    await expect(statusOf(kept)).resolves.toBe(JobStatus.Running);

    finish('b');
    await expect(jobs.wait(kept)).resolves.toMatchObject({ status: JobStatus.Complete });
  });

  it('reports and publishes the progress of every running job', async () => {
    const ids = await jobs.queueAll([backup('a'), backup('b')], { concurrent: true });
    await until(() => backups.started.length === 2);

    const [first, second] = await Promise.all(ids.map((id) => jobs.get(id)));
    expect(first?.progress?.currentFiles).toEqual(['a']);
    expect(second?.progress?.currentFiles).toEqual(['b']);

    jobs.publishProgress();
    jobs.publishProgress();
    expect(
      events.filter(({ type }) => type === 'JobTick').map((event) => event.type === 'JobTick' && event.jobId),
    ).toEqual(ids);

    finish('a');
    finish('b');
    await Promise.all(ids.map((id) => jobs.wait(id)));
  });

  it('stops every running job as interrupted once it is no longer the leader', async () => {
    const ids = await jobs.queueAll([backup('a'), backup('b')], { concurrent: true });
    const settled = Promise.allSettled(ids.map((id) => jobs.wait(id)));
    await until(() => backups.started.length === 2);

    await jobs.stepDown();

    const results = await settled;
    expect(results.map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    await expect(Promise.all(ids.map((id) => statusOf(id)))).resolves.toEqual([
      JobStatus.Incomplete,
      JobStatus.Incomplete,
    ]);
  });

  it('interrupts only jobs it is not running itself when it takes over', async () => {
    const { id: orphan } = await db
      .insertInto('futo_backups_jobs')
      .values({
        name: JobName.RepositoryBackup,
        repositoryId: 'orphan',
        data: { repositoryId: 'orphan' },
        status: JobStatus.Running,
        logFilePath: 'logs/jobs/orphan.jsonl',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const ids = await jobs.queueAll([backup('a'), backup('b')], { concurrent: true });
    await until(() => backups.started.length === 2);

    await expect(jobs.takeOver()).resolves.toEqual([expect.objectContaining({ id: orphan })]);
    await expect(statusOf(orphan)).resolves.toBe(JobStatus.Incomplete);
    await expect(Promise.all(ids.map((id) => statusOf(id)))).resolves.toEqual([JobStatus.Running, JobStatus.Running]);
    await expect(jobs.queueUnlessActive(backup('c'))).resolves.toBeUndefined();

    finish('a');
    finish('b');
    await Promise.all(ids.map((id) => jobs.wait(id)));
  });
});
