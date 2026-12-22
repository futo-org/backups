import { BeforeApplicationShutdown, Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { BOOTSTRAP_LOCK, LEADER_ELECTION_INTERVAL_MS, LEADER_LOCK } from '../const.js';
import { LegacyStateRepository } from '../legacy-sqlite/legacyState.repository.js';
import { BootstrapRepository } from '../repositories/bootstrap.repository.js';
import { ConfigRepository } from '../repositories/config.repository.js';
import { DatabaseRepository } from '../repositories/database.repository.js';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import { ResticRepository } from '../repositories/restic.repository.js';
import { discardStateCacheDirectory } from '../utils/cache.js';
import { RESTIC_NOT_FOUND_MESSAGE } from '../utils/errors.js';
import { AutomaticSpeedTestService } from './automaticSpeedTest.service.js';
import { ConfigService } from './config.service.js';
import { IntegrationsService } from './integrations.service.js';
import { JobService } from './job.service.js';
import { ResticEndpointService } from './resticEndpoint.service.js';
import { ScheduleService } from './schedule.service.js';

@Injectable()
export class BootstrapService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private election?: NodeJS.Timeout;
  private electing?: Promise<boolean>;
  private draining?: Promise<void>;
  private pauses = 0;

  constructor(
    private readonly logger: LoggingRepository,
    private readonly database: DatabaseRepository,
    private readonly legacyState: LegacyStateRepository,
    private readonly jobService: JobService,
    private readonly config: ConfigRepository,
    private readonly configService: ConfigService,
    private readonly schedule: ScheduleService,
    private readonly bootstrap: BootstrapRepository,
    private readonly moduleConfig: ModuleConfigRepository,
    private readonly integrations: IntegrationsService,
    private readonly restic: ResticRepository,
    private readonly resticEndpoints: ResticEndpointService,
    private readonly automaticSpeedTest: AutomaticSpeedTestService,
  ) {
    this.logger.setContext(BootstrapService.name);
  }

  async onApplicationBootstrap() {
    try {
      if (!Intl.DateTimeFormat().resolvedOptions().timeZone) {
        this.logger.warn(
          'The server time zone could not be resolved and may be invalid or unrecognised. Set TZ to a valid IANA time zone such as Europe/Berlin. Startup will continue, but schedule times cannot be labelled with a time zone and next-run previews will be unavailable.',
        );
      }

      await this.elect();

      if (this.moduleConfig.hasLock()) {
        await discardStateCacheDirectory(this.moduleConfig.get());
      }

      await this.initialiseState();
      await this.configService.bootstrap();
      await this.schedule.bootstrap();
      await this.reconcileJobs();
      await this.schedule.resumeInterruptedBackups();
      await this.integrations.bootstrap();
      await this.schedule.reportSchedules();
      await this.resticEndpoints.bootstrap();
      await this.automaticSpeedTest.bootstrap();

      const { backends, repositories, activeSchedules } = await this.config.getStateSummary();
      this.logger.log('Successfully finished FUTO Backups bootstrap.');
      this.logger.log(
        `Found ${backends} ${backends === 1 ? 'backend' : 'backends'}, ${repositories} ${repositories === 1 ? 'repository' : 'repositories'}, and ${activeSchedules} active ${activeSchedules === 1 ? 'schedule' : 'schedules'}.`,
      );

      if (!(await this.restic.isAvailable())) {
        this.logger.warn(RESTIC_NOT_FOUND_MESSAGE);
      }

      this.bootstrap.markReady();
      this.keepElecting();
    } catch (error) {
      this.logger.error('Failed to initialise FUTO Backups with cause:', error);
      this.bootstrap.markFailed(error);
    }
  }

  // a replica restarting while others run is no cold start: the queue they accepted is still wanted
  private async reconcileJobs() {
    if (this.moduleConfig.isClustered()) {
      await this.jobService.takeOver();
      return;
    }

    await this.jobService.bootstrap();
  }

  beforeApplicationShutdown() {
    clearInterval(this.election);
    this.election = undefined;
  }

  private async initialiseState() {
    if (this.moduleConfig.get().requireLock) {
      await this.database.withSessionLock(BOOTSTRAP_LOCK, () => this.migrateAndSeedState());
      return;
    }

    await this.migrateAndSeedState();
  }

  private async migrateAndSeedState() {
    await this.database.runMigrations();
    await this.legacyState.importFrom(this.moduleConfig.get().statePath);
    await this.config.bootstrap();
  }

  private elect() {
    this.electing ??= this.tryAcquireLeadership().finally(() => {
      this.electing = undefined;
    });

    return this.electing;
  }

  private async tryAcquireLeadership() {
    if (!this.moduleConfig.get().requireLock || this.moduleConfig.hasLock()) {
      return false;
    }

    const release = await this.holdLeaderLock();
    if (!release) {
      return false;
    }

    this.moduleConfig.acquireLock(release);
    this.logger.log('Acquired leadership, this instance now runs jobs and schedules');

    return true;
  }

  private holdLeaderLock() {
    return this.database.holdLock(LEADER_LOCK, {
      onLost: () => this.onLeadershipLost(),
      isPaused: () => this.pauses > 0,
    });
  }

  // a database restore terminates every connection, the leader lock's included, and must not be raced by takeovers
  async withLeadershipPaused<T>(work: () => Promise<T>): Promise<T> {
    const wasLeader = this.moduleConfig.get().requireLock === true && this.moduleConfig.hasLock();
    this.pauses++;

    try {
      return await work();
    } finally {
      this.pauses--;
      if (wasLeader && this.pauses === 0) {
        await this.reclaimLeadership();
      }
    }
  }

  private async reclaimLeadership() {
    try {
      await this.moduleConfig.releaseHeldLock();
      const release = await this.holdLeaderLock();
      if (release) {
        this.moduleConfig.acquireLock(release);
        return;
      }

      this.logger.warn('Another instance took leadership while this one was restoring the database');
    } catch (error) {
      this.logger.warn('Failed to reclaim leadership after restoring the database', error);
    }
  }

  private onLeadershipLost() {
    this.moduleConfig.loseLock();
    this.logger.warn('Lost leadership: the database connection holding the leader lock dropped');

    this.draining = this.jobService.stepDown().finally(() => {
      this.draining = undefined;
    });
  }

  private keepElecting() {
    if (!this.moduleConfig.get().requireLock || this.election) {
      return;
    }

    this.election = setInterval(() => this.takeOverIfLeaderlessSafely(), LEADER_ELECTION_INTERVAL_MS);
    this.election.unref();
  }

  private takeOverIfLeaderlessSafely() {
    this.takeOverIfLeaderless().catch((error: unknown) => this.logger.error('Failed to take over leadership:', error));
  }

  private async takeOverIfLeaderless() {
    if (this.pauses > 0) {
      return;
    }

    try {
      await this.draining;
      if (await this.elect()) {
        await this.jobService.takeOver();
        await this.schedule.resumeInterruptedBackups();
      }
    } catch (error) {
      this.logger.warn('Leader election attempt failed', error);
    }
  }
}
