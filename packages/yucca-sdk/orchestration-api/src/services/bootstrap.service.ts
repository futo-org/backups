import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { LegacyStateRepository } from '../legacy-sqlite/legacyState.repository.js';
import { BootstrapRepository } from '../repositories/bootstrap.repository.js';
import { ConfigRepository } from '../repositories/config.repository.js';
import { DatabaseRepository } from '../repositories/database.repository.js';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import { ResticRepository } from '../repositories/restic.repository.js';
import { discardStateCacheDirectory } from '../utils/cache.js';
import { RESTIC_NOT_FOUND_MESSAGE } from '../utils/errors.js';
import { ConfigService } from './config.service.js';
import { IntegrationsService } from './integrations.service.js';
import { JobService } from './job.service.js';
import { ResticEndpointService } from './resticEndpoint.service.js';
import { ScheduleService } from './schedule.service.js';

@Injectable()
export class BootstrapService implements OnApplicationBootstrap {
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

      if (this.moduleConfig.get().requireLock && !this.moduleConfig.hasLock()) {
        const release = await this.database.holdLock('futo_backups_module_config');
        if (release) {
          this.moduleConfig.acquireLock(release);
        }
      }

      if (this.moduleConfig.hasLock()) {
        await discardStateCacheDirectory(this.moduleConfig.get());
      }

      await this.database.runMigrations();
      await this.legacyState.importFrom(this.moduleConfig.get().statePath);

      await this.config.bootstrap();
      await this.configService.bootstrap();
      await this.schedule.bootstrap();
      await this.jobService.bootstrap();
      await this.integrations.bootstrap();
      await this.resticEndpoints.bootstrap();

      const { backends, repositories, activeSchedules } = await this.config.getStateSummary();
      this.logger.log('Successfully finished FUTO Backups bootstrap.');
      this.logger.log(
        `Found ${backends} ${backends === 1 ? 'backend' : 'backends'}, ${repositories} ${repositories === 1 ? 'repository' : 'repositories'}, and ${activeSchedules} active ${activeSchedules === 1 ? 'schedule' : 'schedules'}.`,
      );

      if (!(await this.restic.isAvailable())) {
        this.logger.warn(RESTIC_NOT_FOUND_MESSAGE);
      }

      this.bootstrap.markReady();
    } catch (error) {
      this.logger.error('Failed to initialise FUTO Backups with cause:', error);
      this.bootstrap.markFailed(error);
    }
  }
}
