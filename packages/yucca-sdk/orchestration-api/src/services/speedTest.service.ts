import {
  BadRequestException,
  BeforeApplicationShutdown,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { YuccaBackend } from '../backends/yucca.backend.js';
import { REPOSITORY_DEFAULT_CLOUD_UUID, SPEED_TEST_FEATURE } from '../const.js';
import { SpeedTestDto, SpeedTestListResponseDto, SpeedTestStatusResponseDto } from '../dto/speedTest.dto.js';
import {
  BackendType,
  InternalEvent,
  JobName,
  JobStatus,
  SpeedTestBlocker,
  SpeedTestDirection,
  SpeedTestImageTheme,
  SpeedTestReason,
  SpeedTestState,
  SpeedTestTrigger,
} from '../enum.js';
import { EventsGateway, type GatewayEvent } from '../events/events.gateway.js';
import { ResticProxyPool } from '../proxy/resticProxyPool.js';
import { renderSpeedTestImage, runSpeedTest, SpeedTestError, SpeedTestProgress } from '../proxy/speedTestProcess.js';
import { BackendRepository } from '../repositories/backend.repository.js';
import { JobRepository } from '../repositories/job.repository.js';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { explainUpstreamError } from '../utils/errors.js';
import { ConfigService } from './config.service.js';
import { TelemetryService } from './telemetry.service.js';

const ENDED_TEST_TTL_MS = 10 * 60 * 1000;
const SILENT_REMOTE_TEST_TTL_MS = 2 * 60 * 1000;
const STOPPED_TEST_RETRY_SECONDS = 5;

const BLOCKERS: Partial<Record<JobName, SpeedTestBlocker>> = {
  [JobName.RepositoryBackup]: SpeedTestBlocker.Backup,
  [JobName.RepositoryRestore]: SpeedTestBlocker.Restore,
  [JobName.RepositoryRestoreFromPoint]: SpeedTestBlocker.Restore,
};
const BLOCKING_JOBS = Object.keys(BLOCKERS) as JobName[];

const STOPPED_BY = {
  [SpeedTestBlocker.Backup]: SpeedTestReason.BackupStarted,
  [SpeedTestBlocker.Restore]: SpeedTestReason.RestoreStarted,
};

const UNFINISHED_STATES = new Set([SpeedTestState.Starting, SpeedTestState.Waiting, SpeedTestState.Running]);

const isUnfinished = ({ state }: SpeedTestDto) => UNFINISHED_STATES.has(state);

class SpeedTestStoppedError extends Error {
  constructor(readonly reason: SpeedTestReason | null) {
    super(reason ?? 'Stopped by a user');
  }
}

type RunningTest = {
  trigger: SpeedTestTrigger;
  test: SpeedTestDto;
  controller: AbortController;
  ended: PromiseWithResolvers<SpeedTestDto>;
};

const newRunningTest = (trigger: SpeedTestTrigger): RunningTest => ({
  trigger,
  test: {
    id: randomUUID(),
    state: SpeedTestState.Starting,
    direction: null,
    position: null,
    estimatedWaitSeconds: null,
    live: null,
    upload: null,
    download: null,
    result: null,
    reason: null,
    message: null,
    retryAfterSeconds: null,
  },
  controller: new AbortController(),
  ended: Promise.withResolvers<SpeedTestDto>(),
});

const applyProgress = (test: SpeedTestDto, progress: SpeedTestProgress): Partial<SpeedTestDto> => {
  const { direction } = progress;

  switch (progress.type) {
    case 'waiting': {
      const { position, estimatedWaitSeconds } = progress;
      return { state: SpeedTestState.Waiting, direction, position, estimatedWaitSeconds, live: null };
    }
    case 'running': {
      const { connections, bitsPerSecond, elapsedMs, totalMs } = progress;
      return {
        state: SpeedTestState.Running,
        direction,
        position: null,
        estimatedWaitSeconds: null,
        live: { connections, bitsPerSecond, elapsedMs, totalMs },
      };
    }
    case 'stage': {
      const { connections, openedConnections, bitsPerSecond, capped, maxBitsPerSecond } = progress;
      const stages = [...(test[direction]?.stages ?? []), { connections, openedConnections, bitsPerSecond, capped }];
      return direction === SpeedTestDirection.Upload
        ? { upload: { maxBitsPerSecond, stages } }
        : { download: { maxBitsPerSecond, stages } };
    }
  }
};

@Injectable()
export class SpeedTestService implements BeforeApplicationShutdown {
  private running?: RunningTest;
  private latest?: { test: SpeedTestDto; seenAt: number };
  private readonly forgottenIds = new Set<string | undefined>();
  private offer?: { accessToken: string; isOffered: boolean };
  private stopped = false;

  constructor(
    private readonly backends: BackendRepository,
    private readonly config: ConfigService,
    private readonly jobs: JobRepository,
    private readonly proxyPool: ResticProxyPool,
    private readonly events: EventsGateway,
    private readonly logger: LoggingRepository,
    private readonly telemetry: TelemetryService,
  ) {
    this.logger.setContext(SpeedTestService.name);
  }

  @OnEvent(InternalEvent.CloudBackendConnected)
  onCloudBackendConnected() {
    if (this.running) {
      this.stop(this.running, null);
    }
  }

  onPeerEvent(event: GatewayEvent) {
    // CloudBackendConnected stays on the instance that signed in, so here a new account shows only as its backend.
    if (event.type === 'BackendCreate' && event.backend.id === REPOSITORY_DEFAULT_CLOUD_UUID) {
      this.onCloudBackendConnected();
    }

    const isManualTestElsewhere = event.type === 'SpeedTestUpdate' && isUnfinished(event.test);
    if (isManualTestElsewhere && this.running?.trigger === SpeedTestTrigger.Automatic) {
      this.stop(this.running, null);
    }
    this.onEvent(event);
  }

  @OnEvent(InternalEvent.GatewayEventPublished)
  onEvent(event: GatewayEvent) {
    if (event.type === 'SpeedTestUpdate') {
      if (!this.forgottenIds.has(event.test.id)) {
        this.latest = { test: event.test, seenAt: Date.now() };
      }
      return;
    }

    if (event.type === 'SpeedTestCancel' && this.running?.trigger === SpeedTestTrigger.Manual) {
      this.stop(this.running, null);
      return;
    }

    if (event.type === 'BackendDelete' && event.backendId === REPOSITORY_DEFAULT_CLOUD_UUID) {
      this.forgetTests(this.running);
      return;
    }

    if (event.type === 'BackendCreate' && event.backend.id === REPOSITORY_DEFAULT_CLOUD_UUID) {
      // The automatic test starts before this event, so it can already be measuring for the new account.
      this.forgetTests(this.running?.trigger === SpeedTestTrigger.Manual ? this.running : undefined);
      return;
    }

    if (event.type === 'JobUpdate' && event.job.status === JobStatus.Running && event.job.name) {
      const blocker = BLOCKERS[event.job.name];
      if (blocker && this.running) {
        this.stop(this.running, STOPPED_BY[blocker]);
      }
    }
  }

  async reconcile() {
    const { running } = this;
    const blocker = running && (await this.getBlocker());
    if (blocker) {
      this.stop(running, STOPPED_BY[blocker]);
    }
  }

  async beforeApplicationShutdown() {
    this.stopped = true;
    if (this.running) {
      this.stop(this.running, SpeedTestReason.ShutDown);
      await this.running.ended.promise;
    }
  }

  async getStatus(): Promise<SpeedTestStatusResponseDto> {
    const test = this.getLatest();
    const [cloud, available, blockedBy, connections] = await Promise.all([
      this.getCloud(),
      (test && isUnfinished(test)) || this.isAvailable(),
      this.getBlocker(),
      this.config.getCloudConnections(),
    ]);

    return { available, blockedBy, connections, test: (cloud && this.getLatest()) ?? null };
  }

  async isAvailable(): Promise<boolean> {
    try {
      const cloud = await this.getCloud();
      if (!cloud || cloud.backend.isSignedOut() || !(await this.proxyPool.isAvailable())) {
        return false;
      }

      return await this.isOffered(cloud);
    } catch (error) {
      this.logger.warn('Could not determine whether speed tests are available', error);
      return false;
    }
  }

  async start(): Promise<SpeedTestDto> {
    if (!(await this.isAvailable())) {
      throw new ConflictException('Speed tests are not available on this installation');
    }

    const latest = this.getLatest();
    if (this.running?.trigger === SpeedTestTrigger.Manual || (latest && isUnfinished(latest))) {
      throw new ConflictException('A speed test is already running');
    }

    const { test } = await this.launch(SpeedTestTrigger.Manual);
    return test;
  }

  async runAutomatic(): Promise<SpeedTestDto | undefined> {
    if (this.running) {
      return;
    }

    const running = await this.launch(SpeedTestTrigger.Automatic);
    return running.ended.promise;
  }

  async cancel(): Promise<void> {
    this.events.publish({ type: 'SpeedTestCancel' });
    if (this.running?.trigger === SpeedTestTrigger.Manual) {
      await this.running.ended.promise;
    }
  }

  async getResults(): Promise<SpeedTestListResponseDto> {
    const cloud = await this.getCloud();
    if (!cloud) {
      return { results: [] };
    }

    const [{ results }, { connectionId }] = await Promise.all([
      cloud.backend.getSpeedTestResults(),
      cloud.backend.getAuth(),
    ]).catch(explainUpstreamError);

    return {
      results: results.filter(
        (result) => result.connectionId === (connectionId ?? null),
      ) as SpeedTestListResponseDto['results'],
    };
  }

  async getImage(id: string, theme: SpeedTestImageTheme): Promise<Buffer> {
    const { results } = await this.getResults();
    const result = results.find((candidate) => candidate.id === id);
    if (!result) {
      throw new NotFoundException('Speed test result not found');
    }

    if (result.trigger !== SpeedTestTrigger.Manual || !result.download) {
      throw new BadRequestException('Only a full speed test with an upload and a download can be shared');
    }

    try {
      return await renderSpeedTestImage(result, theme);
    } catch (error) {
      this.logger.error('Failed to draw the speed test image', error);
      throw new ServiceUnavailableException('The image could not be made; restic-proxy may need an update');
    }
  }

  private async launch(trigger: SpeedTestTrigger): Promise<RunningTest> {
    if (this.stopped) {
      throw new ServiceUnavailableException('The server is shutting down');
    }

    const preempted = this.running;
    const running = newRunningTest(trigger);
    // Registered before looking for jobs, so that one starting in between still finds this test and stops it.
    this.running = running;
    if (preempted) {
      this.stop(preempted, null);
    }

    try {
      const blocker = await this.getBlocker();
      if (blocker) {
        throw new ConflictException({
          message: `A speed test cannot run while a ${blocker} is queued or running`,
          reason: STOPPED_BY[blocker],
        });
      }
    } catch (error) {
      await preempted?.ended.promise;
      this.release(running);
      throw error;
    }

    this.update(running, {});
    this.run(running, preempted).catch((error: unknown) => this.logger.error('Failed to run a speed test:', error));
    return running;
  }

  private async run(running: RunningTest, preempted: RunningTest | undefined) {
    try {
      await preempted?.ended.promise;
      const result = await this.measure(running);
      this.update(running, { state: SpeedTestState.Finished, live: null, result });
    } catch (error) {
      this.fail(running, error);
    } finally {
      this.release(running);
    }
  }

  private forgetTests(running: RunningTest | undefined) {
    this.forgottenIds.add(this.latest?.test.id).add(running?.test.id);
    this.latest = undefined;
    if (running) {
      this.stop(running, null);
    }
  }

  private release(running: RunningTest) {
    if (this.running === running) {
      this.running = undefined;
    }
    running.ended.resolve(running.test);
  }

  private async measure(running: RunningTest) {
    const { signal } = running.controller;
    const cloud = await this.getCloud();
    if (!cloud) {
      throw new SpeedTestError(SpeedTestReason.NotAllowed, 'No FUTO Backups account is connected');
    }

    const options = {
      apiUrl: `${await cloud.backend.getBaseUrl()}/api`,
      sessionToken: cloud.accessToken,
      connections: await this.config.getCloudConnections(),
      trigger: running.trigger,
      signal,
      onProgress: (progress: SpeedTestProgress) => this.update(running, applyProgress(running.test, progress)),
    };

    try {
      return await runSpeedTest(options);
    } catch (error) {
      const isQueued = error instanceof SpeedTestError && error.reason === SpeedTestReason.AlreadyQueued;
      if (!isQueued || running.trigger !== SpeedTestTrigger.Manual) {
        throw error;
      }

      // A test that was just stopped holds its place until the speed-test service sees its traffic stop.
      await sleep((error.retryAfterSeconds ?? STOPPED_TEST_RETRY_SECONDS) * 1000, undefined, { signal });
      return runSpeedTest(options);
    }
  }

  private stop(running: RunningTest, reason: SpeedTestReason | null) {
    running.controller.abort(new SpeedTestStoppedError(reason));
  }

  private fail(running: RunningTest, error: unknown) {
    const ended = { live: null, position: null, estimatedWaitSeconds: null };
    const { signal } = running.controller;
    if (signal.aborted) {
      const { reason } = signal.reason as SpeedTestStoppedError;
      this.update(running, { ...ended, state: SpeedTestState.Cancelled, reason });
      return;
    }

    const { reason, message, retryAfterSeconds } =
      error instanceof SpeedTestError
        ? error
        : new SpeedTestError(SpeedTestReason.Unknown, error instanceof Error ? error.message : String(error));
    this.logger.warn(`The ${running.trigger} speed test failed: ${reason}`, error);
    this.telemetry.submitStructuredLog('Speed test failed', { trigger: running.trigger, reason, message });
    this.update(running, { ...ended, state: SpeedTestState.Failed, reason, message, retryAfterSeconds });
  }

  private update(running: RunningTest, changes: Partial<SpeedTestDto>) {
    running.test = { ...running.test, ...changes };
    if (this.isShown(running)) {
      this.events.publish({ type: 'SpeedTestUpdate', test: running.test });
    }
  }

  private isShown({ trigger, test }: RunningTest) {
    if (this.forgottenIds.has(test.id)) {
      return false;
    }

    if (trigger === SpeedTestTrigger.Manual) {
      return true;
    }

    const latest = this.getLatest();
    const isManualTestActive = this.running?.test.id !== test.id || (latest !== undefined && isUnfinished(latest));
    return test.state === SpeedTestState.Finished && !isManualTestActive;
  }

  private getLatest() {
    if (!this.latest) {
      return;
    }

    const { test, seenAt } = this.latest;
    const isLocal = this.running?.test.id === test.id;
    const ttl = isUnfinished(test) ? SILENT_REMOTE_TEST_TTL_MS : ENDED_TEST_TTL_MS;
    return isLocal || Date.now() - seenAt < ttl ? test : undefined;
  }

  private async getBlocker() {
    const job = await this.jobs.getActive(...BLOCKING_JOBS);
    return (job && BLOCKERS[job.name]) ?? null;
  }

  private async isOffered({ backend, accessToken }: { backend: YuccaBackend; accessToken: string }) {
    try {
      const features = await backend.getFeatures();
      this.offer = { accessToken, isOffered: features[SPEED_TEST_FEATURE] === true };
    } catch (error) {
      if (this.offer?.accessToken !== accessToken) {
        throw error;
      }
    }

    return this.offer.isOffered;
  }

  private async getCloud() {
    const cloud = await this.backends.getBackend(REPOSITORY_DEFAULT_CLOUD_UUID);
    if (cloud?.configuration.type !== BackendType.Yucca || !(cloud.backend instanceof YuccaBackend)) {
      return;
    }

    return { backend: cloud.backend, accessToken: cloud.configuration.accessToken };
  }
}
