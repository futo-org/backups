import type { RepositoryScheduleRequestDto } from '@futo-org/backups-api-client';
import { BadRequestException, BeforeApplicationShutdown, Injectable, NotFoundException } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob, CronTime } from 'cron';
import { Selectable, Updateable } from 'kysely';
import { createHash, randomUUID } from 'node:crypto';
import {
  ScheduleCreateRequestDto,
  ScheduleCreateResponseDto,
  ScheduleDefaultsDto,
  ScheduleListResponseDto,
  ScheduleUpdateRequestDto,
  ScheduleUpdateResponseDto,
} from '../dto/schedule.dto.js';
import { JobName, JobStatus } from '../enum.js';
import { EventsGateway, GatewayEvent } from '../events/events.gateway.js';
import { BackendRepository } from '../repositories/backend.repository.js';
import { ConfigRepository } from '../repositories/config.repository.js';
import { JobRepository } from '../repositories/job.repository.js';
import { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import { RepositoryRepository } from '../repositories/repository.repository.js';
import { RepositoryIntegrationImmichRepository } from '../repositories/repositoryIntegrationImmich.repository.js';
import { ScheduleRepository } from '../repositories/schedule.repository.js';
import { RepositoryTable } from '../schema/tables/repository.table.js';
import { ScheduleTable } from '../schema/tables/schedule.table.js';
import { getResumeDelay, RESUME_HISTORY_LIMIT } from '../utils/backupResume.js';
import { TelemetryService } from './telemetry.service.js';

const SCHEDULE_REPORT_RETRY_MS = 15 * 60_000;
const MAX_REPORTED_SCHEDULES = 32;
const INTERVAL_SAMPLE_START = new Date(Date.UTC(2026, 0, 1));
const INTERVAL_SAMPLE_RUNS = 8;

const averageInterval = (cron: string) => {
  const time = new CronTime(cron, 'UTC');
  const first = time.getNextDateFrom(INTERVAL_SAMPLE_START, 'UTC');
  let last = first;
  for (let run = 1; run < INTERVAL_SAMPLE_RUNS; run++) {
    last = time.getNextDateFrom(last.toJSDate(), 'UTC');
  }
  return (last.toMillis() - first.toMillis()) / (INTERVAL_SAMPLE_RUNS - 1);
};

const mostFrequent = (crons: string[], limit: number) => {
  if (crons.length <= limit) {
    return crons.toSorted();
  }

  return crons
    .map((cron) => ({ cron, interval: averageInterval(cron) }))
    .toSorted((a, b) => a.interval - b.interval || a.cron.localeCompare(b.cron))
    .slice(0, limit)
    .map(({ cron }) => cron)
    .toSorted();
};

@Injectable()
export class ScheduleService implements BeforeApplicationShutdown {
  constructor(
    private readonly events: EventsGateway,
    private readonly schedule: ScheduleRepository,
    private readonly schedulerRegistry: SchedulerRegistry,
    private readonly moduleConfig: ModuleConfigRepository,
    private readonly integrationImmich: RepositoryIntegrationImmichRepository,
    private readonly telemetry: TelemetryService,
    private readonly jobs: JobRepository,
    private readonly config: ConfigRepository,
    private readonly repository: RepositoryRepository,
    private readonly backend: BackendRepository,
  ) {
    this.jobs.onUploadRetry = (repositoryId) => {
      this.planUploadRetries(repositoryId).catch((error: unknown) =>
        this.telemetry.submitStructuredLog('Could not schedule retry', { repositoryId, error }),
      );
    };
  }

  private readonly cronJobs = new Set<string>();
  private cronSync: Promise<void> = Promise.resolve();
  private readonly uploadRetries = new Map<string, NodeJS.Timeout>();
  private readonly pendingResumes = new Map<string, NodeJS.Timeout>();
  private readonly reportedSchedules = new Map<string, string>();
  private readonly schedulesToClear = new Set<string>();
  private reportRetry?: NodeJS.Timeout;
  private scheduleReports: Promise<void> = Promise.resolve();

  beforeApplicationShutdown() {
    this.jobs.onUploadRetry = undefined;
    for (const timer of this.pendingResumes.values()) {
      clearTimeout(timer);
    }

    this.pendingResumes.clear();
    for (const timer of this.uploadRetries.values()) {
      clearTimeout(timer);
    }
    this.uploadRetries.clear();
    clearTimeout(this.reportRetry);
    this.reportRetry = undefined;
  }

  async resumeInterruptedBackups() {
    if (!this.moduleConfig.hasLock()) {
      return;
    }

    try {
      await this.planUploadRetries();
      for (const repositoryId of await this.jobs.getInterruptedRepositoryIds(JobName.RepositoryBackup)) {
        if (!this.pendingResumes.has(repositoryId)) {
          await this.scheduleResume(repositoryId);
        }
      }
    } catch (error) {
      this.telemetry.submitStructuredLog('Failed to look for interrupted backups', { error });
    }
  }

  private async planUploadRetries(repositoryId?: string) {
    if (!this.moduleConfig.hasLock()) {
      return;
    }
    for (const retry of await this.jobs.pendingUploadRetries(repositoryId)) {
      clearTimeout(this.uploadRetries.get(retry.repositoryId));
      const timer = setTimeout(
        () => {
          this.uploadRetries.delete(retry.repositoryId);
          this.retryUpload(retry).catch((error: unknown) =>
            this.telemetry.submitStructuredLog('Failed to retry scheduled backup', {
              repositoryId: retry.repositoryId,
              error,
            }),
          );
        },
        Math.max(0, Date.parse(retry.retryAt) - Date.now()),
      );
      timer.unref();
      this.uploadRetries.set(retry.repositoryId, timer);
    }
  }

  private async retryUpload(retry: Awaited<ReturnType<JobRepository['pendingUploadRetries']>>[number]) {
    const schedule = await this.schedule.get(retry.scheduleId);
    if (!schedule || schedule.paused || !schedule.repositories.includes(retry.repositoryId)) {
      return;
    }
    const repository = await this.repository.get(retry.repositoryId);
    if (!repository || repository.restoreOnly || !this.moduleConfig.hasLock()) {
      return;
    }
    await this.jobs.queueUploadRetry(retry);
  }

  private async scheduleResume(repositoryId: string) {
    const history = await this.jobs.getRecent(repositoryId, JobName.RepositoryBackup, RESUME_HISTORY_LIMIT);
    const delay = getResumeDelay(history);

    this.telemetry.submitStructuredLog('Resuming interrupted backup', { repositoryId, delay });

    const timer = setTimeout(() => this.resumeBackupSafely(repositoryId), delay);
    timer.unref();
    this.pendingResumes.set(repositoryId, timer);
  }

  private resumeBackupSafely(repositoryId: string) {
    this.resumeBackup(repositoryId).catch((error: unknown) =>
      this.telemetry.submitStructuredLog('Failed to resume interrupted backup', { repositoryId, error }),
    );
  }

  private async resumeBackup(repositoryId: string) {
    this.pendingResumes.delete(repositoryId);

    try {
      const reason = await this.getResumeSkipReason(repositoryId);
      if (reason) {
        this.telemetry.submitStructuredLog('Not resuming interrupted backup', { repositoryId, reason });
        return;
      }

      const jobId = await this.jobs.queue({ name: JobName.RepositoryBackup, data: { repositoryId, resumed: true } });
      this.telemetry.submitStructuredLog('Queued resumed backup', { repositoryId, jobId });
    } catch (error) {
      this.telemetry.submitStructuredLog('Failed to resume interrupted backup', { repositoryId, error });
    }
  }

  private async getResumeSkipReason(repositoryId: string) {
    if (!this.moduleConfig.hasLock()) {
      return 'this instance is no longer the leader';
    }

    const repository = await this.repository.get(repositoryId);
    if (!repository) {
      return 'the repository no longer exists';
    }

    if (repository.restoreOnly) {
      return 'the repository is restore-only';
    }

    const latest = await this.jobs.getLatest(repositoryId, JobName.RepositoryBackup);
    if (latest?.status !== JobStatus.Incomplete) {
      return 'another backup was queued since';
    }

    const schedules = await this.schedule.getAll();
    const linked = schedules.filter(({ repositories }) => repositories.includes(repositoryId));
    if (linked.length > 0 && linked.every(({ paused }) => paused)) {
      return 'its schedule is paused';
    }
  }

  reportSchedules() {
    const report = this.scheduleReports.then(() => this.reportAllSchedules());
    this.scheduleReports = report;
    return report;
  }

  private async reportAllSchedules() {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!this.moduleConfig.hasLock() || !timezone) {
      return;
    }

    let reported = true;
    try {
      const schedules = await this.schedule.getAll();
      for (const repository of await this.repository.getAll()) {
        reported = (await this.reportSchedule(repository, schedules, timezone)) && reported;
      }
    } catch (error) {
      reported = false;
      this.telemetry.submitStructuredLog('Failed to report backup schedules', { error });
    }

    if (!reported) {
      this.retryScheduleReports();
    }
  }

  async onRestoreOnlyChanged(repositoryId: string, restoreOnly: boolean) {
    if (restoreOnly) {
      this.schedulesToClear.add(repositoryId);
    } else {
      this.schedulesToClear.delete(repositoryId);
    }

    await this.reportSchedules();
  }

  private retryScheduleReports() {
    if (this.reportRetry) {
      return;
    }

    this.reportRetry = setTimeout(() => {
      this.reportRetry = undefined;
      this.reportSchedules().catch((error: unknown) =>
        this.telemetry.submitStructuredLog('Failed to report backup schedules', { error }),
      );
    }, SCHEDULE_REPORT_RETRY_MS);
    this.reportRetry.unref();
  }

  private async reportSchedule(
    repository: Selectable<RepositoryTable>,
    schedules: Awaited<ReturnType<ScheduleRepository['getAll']>>,
    timezone: string,
  ): Promise<boolean> {
    const clearing = repository.restoreOnly && this.schedulesToClear.has(repository.id);
    if (repository.restoreOnly && !clearing) {
      return true;
    }

    const report = clearing
      ? { schedules: [], paused: false }
      : await this.toScheduleReport(repository, schedules, timezone);
    const key = `${repository.backendId}/${repository.remoteId}`;
    const fingerprint = JSON.stringify(report);
    if (this.reportedSchedules.get(key) === fingerprint) {
      this.schedulesToClear.delete(repository.id);
      return true;
    }

    const result = await this.backend.getBackend(repository.backendId);
    if (!result?.backend.isMetricsCapable() || result.backend.isSignedOut()) {
      return true;
    }

    try {
      await result.backend.reportSchedule(repository.remoteId, report);
      this.reportedSchedules.set(key, fingerprint);
      this.schedulesToClear.delete(repository.id);
      return true;
    } catch (error) {
      this.telemetry.submitStructuredLog('Failed to report backup schedule', { repositoryId: repository.id, error });
      return false;
    }
  }

  private async toScheduleReport(
    repository: Selectable<RepositoryTable>,
    schedules: Awaited<ReturnType<ScheduleRepository['getAll']>>,
    timezone: string,
  ): Promise<RepositoryScheduleRequestDto> {
    const linked = schedules.filter(({ repositories }) => repositories.includes(repository.id));
    const active = linked.filter(({ paused }) => !paused);
    const reported = active.length > 0 ? active : linked;
    const crons = new Set(await Promise.all(reported.map(({ cron }) => this.resolveCron(cron))));

    return {
      schedules: mostFrequent([...crons], MAX_REPORTED_SCHEDULES).map((cron) => ({ cron, timezone })),
      paused: linked.length > 0 && active.length === 0,
    };
  }

  async bootstrap() {
    for (const id of this.cronJobs) {
      this.schedulerRegistry.deleteCronJob(id);
    }

    this.cronJobs.clear();

    for (const schedule of await this.schedule.getAll()) {
      await this.createCronJob(schedule.id, schedule.cron, schedule.paused);
    }
  }

  async onEvent(event: GatewayEvent) {
    if (
      event.type === 'JobUpdate' &&
      event.job.name === JobName.RepositoryBackup &&
      event.job.status === JobStatus.Failed
    ) {
      await this.planUploadRetries(event.repositoryId);
      return;
    }

    if (event.type === 'ScheduleCreate') {
      await this.syncCronJob(event.schedule.id);
      return;
    }

    if (event.type === 'ScheduleDelete') {
      await this.syncCronJob(event.scheduleId);
      return;
    }

    if (event.type === 'ScheduleUpdate' && ('cron' in event.schedule || 'paused' in event.schedule)) {
      await this.syncCronJob(event.scheduleId);
    }
  }

  reconcile() {
    return this.enqueueCronSync(async () => {
      const schedules = await this.schedule.getAll();
      const ids = new Set(schedules.map(({ id }) => id));

      for (const id of this.cronJobs) {
        if (!ids.has(id)) {
          this.cronJobs.delete(id);
          this.schedulerRegistry.deleteCronJob(id);
        }
      }

      for (const { id, cron, paused } of schedules) {
        await this.registerCronJob(id, cron, paused);
      }

      await this.reportSchedules();
    });
  }

  private syncCronJob(id: string) {
    return this.enqueueCronSync(async () => {
      await this.applyCronJob(id);
      await this.reportSchedules();
    });
  }

  private enqueueCronSync(sync: () => Promise<void>) {
    const synced = this.cronSync.then(sync);
    this.cronSync = synced.catch(() => {});
    return synced;
  }

  private async applyCronJob(id: string) {
    const schedule = await this.schedule.get(id);

    if (!schedule) {
      if (this.cronJobs.delete(id)) {
        this.schedulerRegistry.deleteCronJob(id);
      }
      return;
    }

    await this.registerCronJob(id, schedule.cron, schedule.paused);
  }

  private async registerCronJob(id: string, cron: string, paused: boolean) {
    if (this.cronJobs.has(id)) {
      await this.updateCronJob(id, cron, paused);
      return;
    }

    await this.createCronJob(id, cron, paused);
  }

  private async resolveCron(cron: string): Promise<string> {
    const { daily, weekly, monthly } = await this.getScheduleDefaults();
    const presets: Record<string, string> = { '@daily': daily, '@weekly': weekly, '@monthly': monthly };
    return presets[cron] ?? cron;
  }

  private async createCronJob(id: string, cron: string, paused: boolean): Promise<void> {
    const expression = await this.resolveCron(cron);
    this.cronJobs.add(id);
    this.schedulerRegistry.addCronJob(
      id,
      new CronJob<null, null>(
        expression,
        () => this.runSchedule(id), // onTick
        undefined, // onComplete
        !paused, // started
        undefined, // timezone
        undefined, // context
        undefined, // runOnInit
        undefined, // utcOffset
        true, // clean up when process exists
      ),
    );
  }

  private async updateCronJob(id: string, cron: string, paused: boolean): Promise<void> {
    const expression = await this.resolveCron(cron);
    const job = this.schedulerRegistry.getCronJob(id);
    if (String(job.cronTime.source) !== expression) {
      job.setTime(new CronTime(expression));
    }

    if (paused) {
      await job.stop();
    } else if (!job.isActive) {
      job.start();
    }
  }

  private async runSchedule(id: string) {
    if (!this.moduleConfig.hasLock()) {
      return;
    }

    const schedule = await this.schedule.get(id);
    if (!schedule) {
      throw new NotFoundException('Schedule not found');
    }

    const { repositories } = schedule;

    const lastRun = new Date();

    this.telemetry.submitStructuredLog(`Running schedule for ${repositories.length} repositories`, {
      scheduleId: id,
      lastRun,
      repositories,
    });

    await this.schedule.updateSchedule(id, { lastRun });

    this.events.publish({
      type: 'ScheduleUpdate',
      scheduleId: id,
      schedule: { lastRun: lastRun.toISOString() },
    });

    if (repositories.length === 0) {
      return;
    }

    const localRepositories = await this.repository.getAll();
    const restoreOnly = new Set(localRepositories.filter((repository) => repository.restoreOnly).map(({ id }) => id));
    const writable = repositories.filter((repositoryId) => !restoreOnly.has(repositoryId));

    const active = await this.jobs.getActiveRepositoryIds(JobName.RepositoryBackup);
    const skipped = writable.filter((repositoryId) => active.includes(repositoryId));
    const toQueue = writable.filter((repositoryId) => !active.includes(repositoryId));

    const jobIds = await this.jobs.queueAll(
      toQueue.map((repositoryId) => ({ name: JobName.RepositoryBackup, data: { repositoryId, scheduleId: id } })),
    );

    for (const repositoryId of skipped) {
      try {
        const repository = await this.repository.get(repositoryId);
        if (!repository) {
          continue;
        }

        const result = await this.backend.getBackend(repository.backendId);
        if (result?.backend.isMetricsCapable()) {
          result.backend.submitMetricBackupEnd(repository.remoteId, 'skipped', 0);
        }
      } catch (error) {
        this.telemetry.submitStructuredLog('Failed to report skipped backup', { scheduleId: id, repositoryId, error });
      }
    }

    await Promise.allSettled(jobIds.map((jobId) => this.jobs.wait(jobId)));

    const lastFinished = new Date();

    await this.schedule.updateSchedule(id, { lastFinished });

    this.telemetry.submitStructuredLog(`Finished running schedule for ${repositories.length} repositories`, {
      scheduleId: id,
      lastFinished,
    });

    this.events.publish({
      type: 'ScheduleUpdate',
      scheduleId: id,
      schedule: { lastFinished: lastFinished.toISOString() },
    });
  }

  async createSchedule({ repositories, paused, ...dto }: ScheduleCreateRequestDto): Promise<ScheduleCreateResponseDto> {
    const id = randomUUID();

    await this.schedule.create({
      id,
      paused,
      ordering: repositories,
      ...dto,
    });

    for (const repository of repositories) {
      await this.schedule.addRepositoryToSchedule(id, repository);
    }

    const schedule = await this.schedule.get(id);
    if (!schedule) {
      throw new NotFoundException('Schedule not found');
    }

    this.telemetry.submitStructuredLog(`Created schedule for ${repositories.length} repositories`, {
      scheduleId: id,
      repositories,
    });

    this.events.publish({
      type: 'ScheduleCreate',
      schedule,
    });

    await this.createCronJob(id, dto.cron, schedule.paused);
    await this.reportSchedules();

    return {
      schedule,
    };
  }

  async getScheduleDefaults(): Promise<ScheduleDefaultsDto> {
    const installationId = await this.config.getInstallationId();
    const hash = createHash('sha256').update(`backup-schedule:${installationId}`).digest();
    const minute = hash.readUInt32BE(0) % 60;
    const weekday = hash.readUInt32BE(4) % 7;
    const monthday = (hash.readUInt32BE(8) % 28) + 1;

    return {
      daily: `${minute} 3 * * *`,
      weekly: `${minute} 3 * * ${weekday}`,
      monthly: `${minute} 3 ${monthday} * *`,
    };
  }

  async getSchedules(): Promise<ScheduleListResponseDto> {
    return {
      schedules: await this.schedule.getAll(),
      defaults: await this.getScheduleDefaults(),
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  }

  async updateSchedule(scheduleId: string, dto: ScheduleUpdateRequestDto): Promise<ScheduleUpdateResponseDto> {
    const integration = await this.integrationImmich.get();
    if (integration?.scheduleId === scheduleId && !(typeof dto.paused === 'boolean' && Object.keys(dto).length === 1)) {
      throw new BadRequestException('Schedule managed by Immich integration');
    }

    return this.applyScheduleUpdate(scheduleId, dto);
  }

  async applyScheduleUpdate(
    scheduleId: string,
    { name, paused, cron, repositories }: ScheduleUpdateRequestDto,
  ): Promise<ScheduleUpdateResponseDto> {
    const linked = new Set(await this.schedule.getRepositoryIds(scheduleId));

    const set: Updateable<ScheduleTable> = {
      name,
      cron,
    };

    if (typeof paused === 'boolean') {
      set.paused = paused;
    }

    if (Array.isArray(repositories)) {
      const incoming = new Set(repositories);
      const toAdd = repositories.filter((id) => !linked.has(id));
      const toRemove = [...linked].filter((id) => !incoming.has(id));

      for (const id of toAdd) {
        await this.schedule.addRepositoryToSchedule(scheduleId, id);
      }

      for (const id of toRemove) {
        await this.schedule.removeRepositoryFromSchedule(scheduleId, id);
      }

      set.ordering = repositories;
    }

    await this.schedule.updateSchedule(scheduleId, set);

    const schedule = await this.schedule.get(scheduleId);
    if (!schedule) {
      throw new NotFoundException('Schedule not found');
    }

    this.telemetry.submitStructuredLog('Updated schedule', {
      scheduleId,
    });

    this.events.publish({
      type: 'ScheduleUpdate',
      scheduleId,
      schedule,
    });

    await this.updateCronJob(scheduleId, schedule.cron, schedule.paused);
    await this.reportSchedules();

    return {
      schedule,
    };
  }

  async removeSchedule(scheduleId: string): Promise<void> {
    const integration = await this.integrationImmich.get();
    if (integration?.scheduleId === scheduleId) {
      throw new BadRequestException('Schedule managed by Immich integration');
    }

    await this.schedule.removeSchedule(scheduleId);
    this.schedulerRegistry.deleteCronJob(scheduleId);
    this.cronJobs.delete(scheduleId);

    this.telemetry.submitStructuredLog(`Deleted schedule`, {
      scheduleId,
    });

    this.events.publish({
      type: 'ScheduleDelete',
      scheduleId,
    });

    await this.reportSchedules();
  }
}
