import { BeforeApplicationShutdown, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { REPOSITORY_DEFAULT_CLOUD_UUID } from '../const.js';
import { InternalEvent, SpeedTestReason, SpeedTestState } from '../enum.js';
import { BackendRepository } from '../repositories/backend.repository.js';
import { AutomaticSpeedTestProgress, ConfigRepository } from '../repositories/config.repository.js';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import { SpeedTestService } from './speedTest.service.js';

const HOUR_MS = 60 * 60 * 1000;
const CHECK_INTERVAL_MS = 60 * 1000;
const SPREAD_MS = 24 * HOUR_MS;
const MIN_RETRY_MS = 3 * HOUR_MS;
const RETRY_SPREAD_MS = 3 * HOUR_MS;

const notBefore = (delayMs: number): AutomaticSpeedTestProgress => ({
  isDone: false,
  notBefore: new Date(Date.now() + delayMs).toISOString(),
});
const spreadOverADay = () => notBefore(Math.random() * SPREAD_MS);
const retryInAFewHours = () => notBefore(MIN_RETRY_MS + Math.random() * RETRY_SPREAD_MS);

@Injectable()
export class AutomaticSpeedTestService implements BeforeApplicationShutdown {
  private timer?: NodeJS.Timeout;
  private checking?: Promise<void>;
  private isMeasuring = false;
  private stopped = false;

  constructor(
    private readonly config: ConfigRepository,
    private readonly backends: BackendRepository,
    private readonly moduleConfig: ModuleConfigRepository,
    private readonly speedTests: SpeedTestService,
    private readonly logger: LoggingRepository,
  ) {
    this.logger.setContext(AutomaticSpeedTestService.name);
  }

  async bootstrap() {
    clearInterval(this.timer);
    const progress = await this.config.getAutomaticSpeedTest();
    if (progress?.isDone) {
      return;
    }

    if (!progress) {
      const isExistingInstall = await this.hasCloudBackend();
      await this.config.setAutomaticSpeedTest(isExistingInstall ? spreadOverADay() : { isDone: false });
    }

    this.timer = setInterval(() => this.checkSafely(), CHECK_INTERVAL_MS);
    this.timer.unref();
  }

  @OnEvent(InternalEvent.CloudBackendConnected)
  onCloudBackendConnected() {
    this.checkSafely();
  }

  async beforeApplicationShutdown() {
    this.stopped = true;
    clearInterval(this.timer);
    if (this.isMeasuring) {
      // Nest shuts SpeedTestService down only after this hook, which waits for the test that service has to stop.
      await this.speedTests.beforeApplicationShutdown();
      await this.checking;
    }
  }

  private checkSafely() {
    this.checking ??= this.check()
      .catch((error: unknown) => this.logger.warn('Failed to run the automatic speed test', error))
      .finally(() => {
        this.checking = undefined;
        this.isMeasuring = false;
      });
  }

  private async check() {
    if (!this.isInCharge()) {
      return;
    }

    const progress = await this.config.getAutomaticSpeedTest();
    if (progress?.isDone) {
      clearInterval(this.timer);
      return;
    }

    const isTooEarly = progress?.notBefore !== undefined && Date.parse(progress.notBefore) > Date.now();
    if (isTooEarly || !(await this.config.hasTelemetry()) || !(await this.hasCloudBackend())) {
      return;
    }

    const next = await this.attempt();
    if (next?.isDone || (next && this.isInCharge())) {
      await this.config.setAutomaticSpeedTest(next);
    }
  }

  private async attempt(): Promise<AutomaticSpeedTestProgress | undefined> {
    if (this.hasUploadLimit()) {
      return retryInAFewHours();
    }

    // Turning the feature on for everyone at once must not send every install to the queue at once.
    if (!(await this.speedTests.isAvailable())) {
      return spreadOverADay();
    }

    if (!this.isInCharge()) {
      return;
    }

    if (this.hasUploadLimit()) {
      return retryInAFewHours();
    }

    this.isMeasuring = true;
    try {
      const test = await this.speedTests.runAutomatic();
      const isDone = test?.state === SpeedTestState.Finished || test?.reason === SpeedTestReason.NotNeeded;
      return isDone ? { isDone } : retryInAFewHours();
    } catch {
      return retryInAFewHours();
    }
  }

  private isInCharge() {
    return !this.stopped && this.moduleConfig.hasLock();
  }

  private hasUploadLimit() {
    return Boolean(this.moduleConfig.get().throttle?.bytesPerSec);
  }

  private async hasCloudBackend() {
    return (await this.backends.getBackend(REPOSITORY_DEFAULT_CLOUD_UUID)) !== undefined;
  }
}
