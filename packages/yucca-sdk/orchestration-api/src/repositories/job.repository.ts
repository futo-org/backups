import { BeforeApplicationShutdown, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { DiscoveryService, Reflector } from '@nestjs/core';
import { Interval } from '@nestjs/schedule';
import { Kysely, Selectable, sql, UpdateQueryBuilder, UpdateResult } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { Writable } from 'node:stream';
import { JobConfig } from '../decorators.js';
import { JobDto, JobProgressDto } from '../dto/job.dto.js';
import { JobName, JobStatus, MetadataKey } from '../enum.js';
import { EventsGateway, GatewayEvent } from '../events/events.gateway.js';
import { JobContext } from '../jobs/jobContext.js';
import { DB } from '../schema/index.js';
import { JobTable } from '../schema/tables/job.table.js';
import { SupportModeService } from '../services/supportMode.service.js';
import { TelemetryService } from '../services/telemetry.service.js';
import { nextUploadRetry } from '../utils/backupResume.js';
import type { BackupJobs } from '../utils/backupState.js';
import { explainConnectivityFailure } from '../utils/connectivity.js';
import {
  getJobStatus,
  LeadershipLostError,
  ShutdownInterruptedError,
  TaskCancelledError,
  writeError,
} from '../utils/errors.js';
import type { JobHandler, JobItem } from '../utils/types.js';
import { DatabaseRepository } from './database.repository.js';
import { LoggingRepository } from './logging.repository.js';
import { ModuleConfigRepository } from './moduleConfig.repository.js';
import { StorageRepository } from './storage.repository.js';
import { SupportContextRepository } from './supportContext.repository.js';

export type Job = Selectable<JobTable>;

const toJobDto = ({
  data,
  logFilePath: _logFilePath,
  sequence: _sequence,
  queuedAt,
  start,
  end,
  outcome,
  ...job
}: Job): JobDto => ({
  ...job,
  queuedAt: queuedAt.toISOString(),
  start: start?.toISOString(),
  end: end?.toISOString(),
  outcome: outcome ?? undefined,
  resumed: 'resumed' in data && data.resumed ? true : undefined,
});

const finishedStatuses = new Set([
  JobStatus.Complete,
  JobStatus.Warn,
  JobStatus.Failed,
  JobStatus.Cancelled,
  JobStatus.Incomplete,
]);
const activeStatuses = [JobStatus.Queued, JobStatus.Running];
const backupQueueLock = `futo_backups_jobs:${JobName.RepositoryBackup}`;

const toQueuedJob = ({ name, data }: JobItem) => {
  const id = randomUUID();

  return {
    id,
    name,
    repositoryId: data.repositoryId,
    data,
    status: JobStatus.Queued,
    logFilePath: join('logs', 'jobs', `${id}.jsonl`),
  };
};

@Injectable()
export class JobRepository implements OnModuleInit, BeforeApplicationShutdown {
  private handlers = new Map<JobName, { label: string; handler: JobHandler<unknown> }>();

  private dispatching?: Promise<void>;
  private running?: {
    job: Job;
    controller: AbortController;
    ctx?: JobContext;
    lastProgressTick?: JobProgressDto;
  };
  onUploadRetry?: (repositoryId: string) => void;
  private stopped = false;
  private activeJobs = new Map<string, PromiseWithResolvers<Job>>();
  private remoteProgress = new Map<string, JobProgressDto>();

  constructor(
    @InjectKysely('orchestrator') private db: Kysely<DB>,
    private readonly discovery: DiscoveryService,
    private readonly reflector: Reflector,
    private readonly moduleConfig: ModuleConfigRepository,
    private readonly storage: StorageRepository,
    private readonly events: EventsGateway,
    private readonly logger: LoggingRepository,
    private readonly telemetry: TelemetryService,
    private readonly supportMode: SupportModeService,
    private readonly supportContext: SupportContextRepository,
    private readonly database: DatabaseRepository,
  ) {
    this.logger.setContext(JobRepository.name);
  }

  onModuleInit() {
    this.handlers.clear();

    for (const { instance, metatype } of this.discovery.getProviders()) {
      if (!metatype) {
        continue;
      }

      const config = this.reflector.get<JobConfig | undefined>(MetadataKey.JobConfig, metatype);
      if (!config) {
        continue;
      }

      const label = metatype.name;
      const existing = this.handlers.get(config.name);
      if (existing) {
        throw new Error(
          `Failed to add job handler for ${label}, ${config.name} is already handled by ${existing.label}`,
        );
      }

      this.handlers.set(config.name, { label, handler: instance as JobHandler<unknown> });
    }

    for (const name of Object.values(JobName)) {
      if (!this.handlers.has(name)) {
        throw new Error(`Failed to find job handler for ${name}`);
      }
    }
  }

  start() {
    return this.interrupt(activeStatuses);
  }

  async takeOver() {
    const interrupted = await this.interrupt([JobStatus.Running]);
    this.dispatchSafely();
    return interrupted;
  }

  stepDown() {
    this.running?.controller.abort(new LeadershipLostError());
    return this.dispatching ?? Promise.resolve();
  }

  private async interrupt(statuses: JobStatus[]) {
    if (!this.moduleConfig.hasLock()) {
      return [];
    }

    const interrupted = await this.db
      .updateTable('futo_backups_jobs')
      .set({ status: JobStatus.Incomplete, end: new Date() })
      .where('status', 'in', statuses)
      .$if(this.running !== undefined, (qb) => qb.where('id', '!=', this.running!.job.id))
      .returningAll()
      .execute();

    for (const job of interrupted) {
      this.events.publish({
        type: 'JobUpdate',
        jobId: job.id,
        repositoryId: job.repositoryId,
        job: { name: job.name, status: job.status, end: job.end?.toISOString() },
      });
      this.settle(job);
    }

    return interrupted;
  }

  async getLogFilePath(id: string) {
    const job = await this.find(id);

    return job && this.resolveLogFilePath(job);
  }

  private resolveLogFilePath(job: Job) {
    return resolve(this.moduleConfig.get().statePath, job.logFilePath);
  }

  private async createCtx(job: Job, signal: AbortSignal) {
    const logFilePath = this.resolveLogFilePath(job);

    try {
      await this.storage.mkdir(dirname(logFilePath), { recursive: true });
    } catch (error) {
      this.logger.warn(`Logging is unavailable for job ${job.id}, running it without a log`, error);
      this.telemetry.submitStructuredLog('Logging is unavailable for job', { jobId: job.id, error });
      return new JobContext(signal, new Writable({ write: (_chunk, _encoding, done) => done() }));
    }

    return new JobContext(signal, this.storage.createWriteStream(logFilePath));
  }

  private async beginSupportSession(job: Job) {
    try {
      return await this.supportMode.begin(job, this.resolveLogFilePath(job));
    } catch (error) {
      this.logger.warn(`Support mode is unavailable for job ${job.id}, running it without`, error);
    }
  }

  async queue(item: JobItem) {
    const [id] = await this.queueAll([item]);

    return id;
  }

  async queueAll(items: JobItem[]) {
    if (items.length === 0) {
      return [];
    }

    const rows = items.map((item) => toQueuedJob(item));
    const backups = rows.filter((row) => row.name === JobName.RepositoryBackup);
    if (backups.length === 0) {
      const jobs = await this.db.insertInto('futo_backups_jobs').values(rows).returningAll().execute();
      this.onQueued(jobs);
      return jobs.map((job) => job.id);
    }

    const { jobs, ids } = await this.database.withLock(backupQueueLock, async (trx) => {
      const active = await trx
        .selectFrom('futo_backups_jobs')
        .select(['repositoryId', 'id', 'data'])
        .where('name', '=', JobName.RepositoryBackup)
        .where(
          'repositoryId',
          'in',
          backups.map((row) => row.repositoryId),
        )
        .where('status', 'in', activeStatuses)
        .execute();
      const retries = new Map(
        active
          .filter(({ data }) => 'retryAttempt' in data && data.retryAttempt)
          .map(({ repositoryId, id }) => [repositoryId, id]),
      );
      const ids = rows.map((row) =>
        row.name === JobName.RepositoryBackup ? (retries.get(row.repositoryId) ?? row.id) : row.id,
      );
      const pending = rows.filter((row, i) => row.id === ids[i]);
      const jobs =
        pending.length > 0 ? await trx.insertInto('futo_backups_jobs').values(pending).returningAll().execute() : [];
      return { jobs, ids };
    });
    this.onQueued(jobs);
    return ids;
  }

  async queueUnlessActive(item: JobItem) {
    if (this.running?.job.name === item.name) {
      return;
    }

    const job = await this.database.withLock(`futo_backups_jobs:${item.name}`, async (trx) => {
      const active = await trx
        .selectFrom('futo_backups_jobs')
        .select('id')
        .where('name', '=', item.name)
        .where('status', 'in', activeStatuses)
        .executeTakeFirst();

      if (active) {
        return;
      }

      return trx.insertInto('futo_backups_jobs').values(toQueuedJob(item)).returningAll().executeTakeFirst();
    });

    if (!job) {
      return;
    }

    this.onQueued([job]);

    return job.id;
  }

  private onQueued(jobs: Job[]) {
    for (const job of jobs) {
      this.events.publish({ type: 'JobCreate', job: toJobDto(job) });
    }

    this.dispatchSafely();
  }

  async get(id: string) {
    const job = await this.findIncludingRunning(id);
    if (!job) {
      return;
    }

    return { ...toJobDto(job), progress: this.getProgress(id) };
  }

  private getProgress(id: string) {
    return this.running?.job.id === id ? this.running.ctx?.progress : this.remoteProgress.get(id);
  }

  async getBackupJobs(repositoryId?: string) {
    const [active, finished, successes] = await Promise.all([
      this.db
        .selectFrom('futo_backups_jobs')
        .selectAll()
        .where('name', '=', JobName.RepositoryBackup)
        .where('status', 'in', activeStatuses)
        .$if(repositoryId !== undefined, (qb) => qb.where('repositoryId', '=', repositoryId!))
        .orderBy('sequence')
        .execute(),
      this.db
        .selectFrom('futo_backups_jobs')
        .distinctOn('repositoryId')
        .selectAll()
        .where('name', '=', JobName.RepositoryBackup)
        .where('status', 'in', [...finishedStatuses])
        .where('start', 'is not', null)
        .$if(repositoryId !== undefined, (qb) => qb.where('repositoryId', '=', repositoryId!))
        .orderBy('repositoryId')
        .orderBy('end', 'desc')
        .orderBy('sequence', 'desc')
        .execute(),
      this.db
        .selectFrom('futo_backups_jobs')
        .select(['repositoryId', (eb) => eb.fn.max('end').as('completedAt')])
        .where('name', '=', JobName.RepositoryBackup)
        .where('status', '=', JobStatus.Complete)
        .where('start', 'is not', null)
        .$if(repositoryId !== undefined, (qb) => qb.where('repositoryId', '=', repositoryId!))
        .groupBy('repositoryId')
        .execute(),
    ]);

    const jobs = new Map<string, BackupJobs>();
    for (const job of finished) {
      jobs.set(job.repositoryId, { lastFinished: toJobDto(job) });
    }

    for (const { repositoryId, completedAt } of successes) {
      if (completedAt) {
        jobs.set(repositoryId, { ...jobs.get(repositoryId), lastSuccessfulBackup: completedAt.toISOString() });
      }
    }

    for (const job of active) {
      const entry = jobs.get(job.repositoryId) ?? {};
      if (!entry.active || (entry.active.status === JobStatus.Queued && job.status === JobStatus.Running)) {
        entry.active = { ...toJobDto(job), progress: this.getProgress(job.id) };
      }
      jobs.set(job.repositoryId, entry);
    }

    return jobs;
  }

  async persistRunning() {
    if (!this.running) {
      return;
    }

    const { sequence: _sequence, ...row } = this.running.job;
    await this.db
      .insertInto('futo_backups_jobs')
      .values(row)
      .onConflict((oc) => oc.column('id').doNothing())
      .execute();
  }

  async getLatestByName(name: JobName) {
    const job = await this.db
      .selectFrom('futo_backups_jobs')
      .selectAll()
      .where('name', '=', name)
      .orderBy('queuedAt', 'desc')
      .orderBy('sequence', 'desc')
      .limit(1)
      .executeTakeFirst();

    return job && toJobDto(job);
  }

  async getActive(name: JobName) {
    if (this.running?.job.name === name) {
      return toJobDto(this.running.job);
    }

    const job = await this.db
      .selectFrom('futo_backups_jobs')
      .selectAll()
      .where('name', '=', name)
      .where('status', 'in', activeStatuses)
      .orderBy('sequence')
      .limit(1)
      .executeTakeFirst();

    return job && toJobDto(job);
  }

  async getActiveForRepository(repositoryId: string, name: JobName) {
    const job = await this.db
      .selectFrom('futo_backups_jobs')
      .selectAll()
      .where('repositoryId', '=', repositoryId)
      .where('name', '=', name)
      .where('status', 'in', activeStatuses)
      .orderBy('sequence')
      .limit(1)
      .executeTakeFirst();

    return job && toJobDto(job);
  }

  async getActiveRepositoryIds(name: JobName) {
    const jobs = await this.db
      .selectFrom('futo_backups_jobs')
      .select('repositoryId')
      .distinct()
      .where('name', '=', name)
      .where('status', 'in', activeStatuses)
      .execute();

    return jobs.map(({ repositoryId }) => repositoryId);
  }

  private find(id: string) {
    return this.db.selectFrom('futo_backups_jobs').selectAll().where('id', '=', id).executeTakeFirst();
  }

  private async findIncludingRunning(id: string) {
    const running = this.running?.job.id === id ? this.running.job : undefined;

    // a restore from point swaps in the restored state database while it runs, which drops its own row until it finishes
    return (await this.find(id)) ?? running;
  }

  async getAll(repositoryId: string) {
    const jobs = await this.db
      .selectFrom('futo_backups_jobs')
      .selectAll()
      .where('repositoryId', '=', repositoryId)
      .orderBy('queuedAt', 'desc')
      .orderBy('sequence', 'desc')
      .execute();

    return jobs.map((job) => toJobDto(job));
  }

  async getLatest(repositoryId: string, name: JobName) {
    const job = await this.db
      .selectFrom('futo_backups_jobs')
      .selectAll()
      .where('repositoryId', '=', repositoryId)
      .where('name', '=', name)
      .orderBy('queuedAt', 'desc')
      .orderBy('sequence', 'desc')
      .limit(1)
      .executeTakeFirst();

    return job && toJobDto(job);
  }

  async getRecent(repositoryId: string, name: JobName, limit: number) {
    const jobs = await this.db
      .selectFrom('futo_backups_jobs')
      .selectAll()
      .where('repositoryId', '=', repositoryId)
      .where('name', '=', name)
      .orderBy('queuedAt', 'desc')
      .orderBy('sequence', 'desc')
      .limit(limit)
      .execute();

    return jobs.map((job) => toJobDto(job));
  }

  async pendingUploadRetries(repositoryId?: string) {
    const latest = await this.db
      .selectFrom('futo_backups_jobs')
      .distinctOn('repositoryId')
      .select(['id', 'repositoryId', 'status', 'data'])
      .where('name', '=', JobName.RepositoryBackup)
      .$if(!!repositoryId, (q) => q.where('repositoryId', '=', repositoryId!))
      .orderBy('repositoryId')
      .orderBy('queuedAt', 'desc')
      .orderBy('sequence', 'desc')
      .execute();
    return latest.flatMap(({ id, repositoryId, status, data }) =>
      status === JobStatus.Failed && 'scheduleId' in data && data.scheduleId && data.retryAt
        ? [
            {
              id,
              repositoryId,
              scheduleId: data.scheduleId,
              retryAt: data.retryAt,
              retryAttempt: (data.retryAttempt ?? 0) + 1,
            },
          ]
        : [],
    );
  }

  async queueUploadRetry({
    id,
    repositoryId,
    scheduleId,
    retryAttempt,
  }: {
    id: string;
    repositoryId: string;
    scheduleId: string;
    retryAttempt: number;
  }) {
    const job = await this.database.withLock(backupQueueLock, async (trx) => {
      const latest = await trx
        .selectFrom('futo_backups_jobs')
        .select(['id', 'status'])
        .where('repositoryId', '=', repositoryId)
        .where('name', '=', JobName.RepositoryBackup)
        .orderBy('queuedAt', 'desc')
        .orderBy('sequence', 'desc')
        .executeTakeFirst();
      if (latest?.id !== id || latest.status !== JobStatus.Failed) {
        return;
      }
      return trx
        .insertInto('futo_backups_jobs')
        .values(toQueuedJob({ name: JobName.RepositoryBackup, data: { repositoryId, scheduleId, retryAttempt } }))
        .returningAll()
        .executeTakeFirstOrThrow();
    });
    if (job) {
      this.onQueued([job]);
    }
  }

  async getInterruptedRepositoryIds(name: JobName) {
    const latest = await this.db
      .selectFrom('futo_backups_jobs')
      .distinctOn('repositoryId')
      .select(['repositoryId', 'status'])
      .where('name', '=', name)
      .orderBy('repositoryId')
      .orderBy('queuedAt', 'desc')
      .orderBy('sequence', 'desc')
      .execute();

    return latest.filter(({ status }) => status === JobStatus.Incomplete).map(({ repositoryId }) => repositoryId);
  }

  async getLastBackup(repositoryId: string): Promise<{ snapshotId: string; totalBytes?: number } | undefined> {
    const snapshotId = sql<string | null>`outcome -> 'summary' ->> 'snapshotId'`;
    const totalBytes = sql<number | null>`(outcome -> 'summary' ->> 'totalBytesProcessed')::int8`;
    const job = await this.db
      .selectFrom('futo_backups_jobs')
      .select([snapshotId.as('snapshotId'), totalBytes.as('totalBytes')])
      .where('repositoryId', '=', repositoryId)
      .where('name', '=', JobName.RepositoryBackup)
      .where(snapshotId, 'is not', null)
      .orderBy('queuedAt', 'desc')
      .orderBy('sequence', 'desc')
      .limit(1)
      .executeTakeFirst();

    return job?.snapshotId ? { snapshotId: job.snapshotId, totalBytes: job.totalBytes ?? undefined } : undefined;
  }

  async onEvent(event: GatewayEvent) {
    if (event.type === 'JobCreate') {
      this.dispatchSafely();
      return;
    }

    if (event.type === 'JobCancel') {
      this.abort(event.jobId);
      return;
    }

    if (event.type === 'JobTick') {
      this.remoteProgress.set(event.jobId, event.progress);
      return;
    }

    if (event.type === 'JobUpdate' && event.job.status && finishedStatuses.has(event.job.status)) {
      this.remoteProgress.delete(event.jobId);

      if (this.activeJobs.has(event.jobId)) {
        const job = await this.find(event.jobId);
        if (job) {
          this.settle(job);
        }
      }
    }
  }

  async reconcile() {
    this.dispatchSafely();

    for (const id of this.activeJobs.keys()) {
      const job = await this.find(id);
      if (job) {
        this.settle(job);
      }
    }

    if (this.remoteProgress.size === 0) {
      return;
    }

    const running = await this.db
      .selectFrom('futo_backups_jobs')
      .select('id')
      .where('id', 'in', [...this.remoteProgress.keys()])
      .where('status', '=', JobStatus.Running)
      .execute();
    const stillRunning = new Set(running.map(({ id }) => id));

    for (const id of this.remoteProgress.keys()) {
      if (!stillRunning.has(id)) {
        this.remoteProgress.delete(id);
      }
    }
  }

  async cancel(id: string) {
    const [cancelled] = await this.cancelQueued((eb) => eb('id', '=', id));
    if (cancelled) {
      return;
    }

    const job = await this.find(id);
    if (!job) {
      throw new NotFoundException('Job not found');
    }

    if (job.status === JobStatus.Running && !this.abort(id)) {
      this.events.publish({ type: 'JobCancel', jobId: id });
    }
  }

  async cancelAll(repositoryId: string) {
    await this.cancelQueued((eb) => eb('repositoryId', '=', repositoryId));

    const running = await this.db
      .selectFrom('futo_backups_jobs')
      .select('id')
      .where('repositoryId', '=', repositoryId)
      .where('status', '=', JobStatus.Running)
      .execute();

    for (const { id } of running) {
      if (!this.abort(id)) {
        this.events.publish({ type: 'JobCancel', jobId: id });
      }
    }

    const stopping = running.map(({ id }) => id);
    if (this.running?.job.repositoryId === repositoryId && !stopping.includes(this.running.job.id)) {
      stopping.push(this.running.job.id);
    }

    await Promise.all(stopping.map((id) => this.wait(id).catch(() => {})));
  }

  async isRestoringFromBackend(backendId: string) {
    const running = this.running?.job;
    if (
      running?.name === JobName.RepositoryRestoreFromPoint &&
      (running.data as { backendId?: string }).backendId === backendId
    ) {
      return true;
    }

    const job = await this.db
      .selectFrom('futo_backups_jobs')
      .select('id')
      .where('name', '=', JobName.RepositoryRestoreFromPoint)
      .where('status', 'in', activeStatuses)
      .where(sql<string>`data->>'backendId'`, '=', backendId)
      .executeTakeFirst();

    return job !== undefined;
  }

  private async cancelQueued(
    where: Parameters<UpdateQueryBuilder<DB, 'futo_backups_jobs', 'futo_backups_jobs', UpdateResult>['where']>[0],
  ) {
    const cancelled = await this.db
      .updateTable('futo_backups_jobs')
      .set({ status: JobStatus.Cancelled, end: new Date() })
      .where('status', '=', JobStatus.Queued)
      .where(where)
      .returningAll()
      .execute();

    for (const job of cancelled) {
      this.events.publish({
        type: 'JobUpdate',
        jobId: job.id,
        repositoryId: job.repositoryId,
        job: { name: job.name, status: job.status, end: job.end?.toISOString() },
      });

      this.settle(job, new TaskCancelledError());
    }

    return cancelled;
  }

  private abort(id: string) {
    if (this.running?.job.id !== id) {
      return false;
    }

    this.running.controller.abort(new TaskCancelledError());

    return true;
  }

  async wait(id: string) {
    let waiter = this.activeJobs.get(id);
    if (!waiter) {
      waiter = Promise.withResolvers<Job>();
      this.activeJobs.set(id, waiter);
    }

    const job = await this.findIncludingRunning(id);
    if (!job) {
      throw new NotFoundException('Job not found');
    }

    this.settle(job);

    return waiter.promise;
  }

  private settle(job: Job, error?: unknown) {
    const waiter = this.activeJobs.get(job.id);
    if (!waiter || job.status === JobStatus.Queued || job.status === JobStatus.Running) {
      return;
    }

    this.activeJobs.delete(job.id);

    if (job.status === JobStatus.Complete) {
      waiter.resolve(job);
    } else {
      waiter.reject(error ?? new Error(toJobDto(job).outcome?.errors.at(-1) ?? job.status));
    }
  }

  async beforeApplicationShutdown() {
    this.stopped = true;
    this.running?.controller.abort(new ShutdownInterruptedError());
    await this.dispatching;
  }

  private dispatchSafely() {
    this.dispatch().catch((error: unknown) => this.logger.error('Failed to dispatch jobs:', error));
  }

  private async dispatch() {
    if (this.dispatching || this.stopped || !this.moduleConfig.hasLock()) {
      return;
    }

    const { promise, resolve } = Promise.withResolvers<void>();
    this.dispatching = promise;

    try {
      while (!this.stopped && this.moduleConfig.hasLock()) {
        const job = await this.claim();
        if (!job) {
          break;
        }

        await this.run(job);
      }
    } catch (error) {
      this.logger.error('Failed to dispatch jobs:', error);
    } finally {
      this.dispatching = undefined;
      resolve();
    }
  }

  private async claim() {
    const job = await this.db
      .updateTable('futo_backups_jobs')
      .set({ status: JobStatus.Running, start: new Date() })
      .where('status', '=', JobStatus.Queued)
      .where('id', '=', (eb) =>
        eb
          .selectFrom('futo_backups_jobs')
          .select('id')
          .where('status', '=', JobStatus.Queued)
          .orderBy('sequence')
          .limit(1)
          .forUpdate()
          .skipLocked(),
      )
      .returningAll()
      .executeTakeFirst();

    if (job) {
      this.events.publish({
        type: 'JobUpdate',
        jobId: job.id,
        repositoryId: job.repositoryId,
        job: { name: job.name, status: job.status, start: job.start?.toISOString() },
      });
    }

    return job;
  }

  private async run(job: Job) {
    this.logger.log(`Running job ${job.name} id=${job.id}`);

    const { handler } = this.handlers.get(job.name)!;
    this.running = { job, controller: new AbortController() };

    const ctx = await this.createCtx(job, this.running.controller.signal);
    this.running.ctx = ctx;

    const support = await this.beginSupportSession(job);

    let error: unknown;
    try {
      try {
        await this.supportContext.run(support, () => handler.run(job.data, ctx));
      } catch (error_) {
        error = error_;
        writeError((event) => ctx.log(event), error);
        await this.explainConnectivity(ctx, error);
      }

      if (
        job.name === JobName.RepositoryBackup &&
        'scheduleId' in job.data &&
        job.data.scheduleId &&
        !ctx.signal.aborted &&
        getJobStatus(error) === JobStatus.Failed
      ) {
        const retryAt = nextUploadRetry(ctx.outcome.errors, job.data.retryAttempt ?? 0, Date.now());
        if (retryAt) {
          job = { ...job, data: { ...job.data, retryAt } };
          ctx.log({ message_type: 'error', error: { message: `Next scheduled retry at ${retryAt}` } });
        }
      }

      if (support) {
        ctx.outcome.support = await support.finish();
      }

      await new Promise<void>((done) => ctx.logWriter.end(done));

      const updateSet = {
        data: job.data,
        status: getJobStatus(error),
        outcome: ctx.outcome,
        end: new Date(),
      };

      const { sequence: _sequence, ...row } = job;

      // a leader that took over meanwhile has already settled this job, and its verdict stands
      const persisted = await this.db
        .insertInto('futo_backups_jobs')
        .values({
          ...row,
          ...updateSet,
        })
        .onConflict((oc) =>
          oc.column('id').doUpdateSet(updateSet).where('futo_backups_jobs.status', '=', JobStatus.Running),
        )
        .returningAll()
        .executeTakeFirst();

      job = persisted ?? (await this.find(job.id)) ?? { ...job, ...updateSet };
    } finally {
      this.running = undefined;
    }

    this.events.publish({
      type: 'JobUpdate',
      jobId: job.id,
      repositoryId: job.repositoryId,
      job: { name: job.name, status: job.status, outcome: ctx.outcome, end: job.end?.toISOString() },
    });

    if (job.status === JobStatus.Failed && 'retryAt' in job.data && job.data.retryAt) {
      this.onUploadRetry?.(job.repositoryId);
    }
    this.settle(job, error);
  }

  private async explainConnectivity(ctx: JobContext, error: unknown) {
    if (getJobStatus(error) !== JobStatus.Failed) {
      return;
    }

    const explanation = await explainConnectivityFailure(ctx.outcome.errors);
    if (explanation) {
      ctx.log({ message_type: 'error', error: { message: explanation } });
    }
  }

  @Interval(1000)
  publishProgress() {
    const progress = this.running?.ctx?.progress;
    if (!this.running || !progress || progress === this.running.lastProgressTick) {
      return;
    }

    this.running.lastProgressTick = progress;
    this.events.publish({
      type: 'JobTick',
      jobId: this.running.job.id,
      repositoryId: this.running.job.repositoryId,
      progress,
    });
  }
}
