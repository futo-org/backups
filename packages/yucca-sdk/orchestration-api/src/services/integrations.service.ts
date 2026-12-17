import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { join } from 'node:path';
import { IMMICH_DATABASE_DUMP_ALERT_FEATURE } from '../const.js';
import {
  ConfigureImmichDatabaseDumpRequestDto,
  ConfigureImmichIntegrationRequestDto,
  ImmichBackupStatusDto,
  ImmichRollbackRequestDto,
  IntegrationsResponseDto,
} from '../dto/integrations.dto.js';
import { BootstrapStatus, InternalEvent, JobName } from '../enum.js';
import { EventsGateway } from '../events/events.gateway.js';
import type { ImmichIntegration } from '../moduleConfig.js';
import { BootstrapRepository } from '../repositories/bootstrap.repository.js';
import { ConfigRepository } from '../repositories/config.repository.js';
import { JobRepository } from '../repositories/job.repository.js';
import { LockRepository } from '../repositories/lock.repository.js';
import { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import { RepositoryRepository } from '../repositories/repository.repository.js';
import { RepositoryIntegrationImmichRepository } from '../repositories/repositoryIntegrationImmich.repository.js';
import { RepositoryPathRepository } from '../repositories/repositoryPath.repository.js';
import { ResticRepository } from '../repositories/restic.repository.js';
import { ScheduleRepository } from '../repositories/schedule.repository.js';
import { ImmichRepositoryConfig } from '../schema/tables/repositoryIntegrationImmich.table.js';
import { getSelectedImmichLibraries } from '../utils/immich.js';
import { BackendService } from './backend.service.js';
import { RepositoryService } from './repository.service.js';
import { ScheduleService } from './schedule.service.js';
import { TelemetryService } from './telemetry.service.js';

@Injectable()
export class IntegrationsService {
  constructor(
    private readonly backendService: BackendService,
    private readonly events: EventsGateway,
    private readonly moduleConfig: ModuleConfigRepository,
    private readonly config: ConfigRepository,
    private readonly repositoryIntegrationImmich: RepositoryIntegrationImmichRepository,
    private readonly repositoryPath: RepositoryPathRepository,
    private readonly repositoryService: RepositoryService,
    private readonly jobs: JobRepository,
    private readonly repository: RepositoryRepository,
    private readonly schedule: ScheduleRepository,
    private readonly scheduleService: ScheduleService,
    private readonly telemetry: TelemetryService,
    private readonly lock: LockRepository,
    private readonly bootstrapRepository: BootstrapRepository,
    private readonly restic: ResticRepository,
  ) {}

  @OnEvent(InternalEvent.ModuleConfigUpdated)
  async onModuleConfigUpdate() {
    if (this.bootstrapRepository.getStatus() === BootstrapStatus.Ready) {
      await this.bootstrap();
    }
  }

  async bootstrap() {
    const { immichIntegration } = this.moduleConfig.get();
    if (!immichIntegration) {
      return;
    }

    const integration = await this.repositoryIntegrationImmich.get();
    if (!integration) {
      return;
    }

    await this.syncImmichRepositoryPaths(integration.id, integration.configuration, immichIntegration);
  }

  async getIntegrationsConfig(): Promise<IntegrationsResponseDto> {
    const { immichIntegration: immichState } = this.moduleConfig.get();
    const immichIntegration = await this.repositoryIntegrationImmich.get();

    return {
      immichState: immichState
        ? { dataPath: immichState.dataPath, dataFolders: immichState.dataFolders, libraries: immichState.libraries }
        : undefined,
      immichIntegration,
    };
  }

  async getImmichBackupStatus(): Promise<ImmichBackupStatusDto> {
    const { immichIntegration } = this.moduleConfig.get();
    const integration = await this.repositoryIntegrationImmich.get();
    const resticAvailable = await this.restic.isAvailable();
    if (!integration || !immichIntegration) {
      return { resticAvailable };
    }

    const [
      { repositories },
      { backends },
      schedule,
      latestBackupJob,
      databaseDump,
      databaseDumpWarningIgnored,
      databaseDumpWarningEnabled,
    ] = await Promise.all([
      this.repositoryService.getRepositories(),
      this.backendService.getBackends(),
      this.schedule.get(integration.scheduleId),
      this.jobs
        .getActiveForRepository(integration.id, JobName.RepositoryBackup)
        .then((active) => active ?? this.jobs.getLatest(integration.id, JobName.RepositoryBackup)),
      immichIntegration.hooks.getImmichDatabaseDumpConfig(),
      this.config.hasIgnoredImmichDatabaseDumpWarning(),
      this.backendService.isCloudFeatureEnabled(IMMICH_DATABASE_DUMP_ALERT_FEATURE).catch(() => false),
    ]);

    const repository = repositories.find((entry) => entry.id === integration.id);

    return {
      integration,
      repository,
      backend: backends.find((entry) => entry.id === repository?.backends?.primary.id),
      schedule,
      latestBackupJob,
      databaseDump,
      databaseDumpWarningIgnored,
      databaseDumpWarningEnabled,
      resticAvailable,
    };
  }

  private static ImmichIntegrationConfig = Symbol('ImmichIntegrationConfig');

  async configureImmichIntegration(dto: ConfigureImmichIntegrationRequestDto): Promise<{ repositoryId: string }> {
    const { immichIntegration } = this.moduleConfig.get();
    if (!immichIntegration) {
      throw new BadRequestException('Immich integration is not enabled.');
    }

    if (dto.repositoryId) {
      const boundRepository = await this.repository.get(dto.repositoryId);
      if (!boundRepository) {
        throw new NotFoundException('Specified repository does not exist');
      }
    }

    return this.lock.tryWithLock(IntegrationsService.ImmichIntegrationConfig, async () => {
      const existingConfiguration = await this.repositoryIntegrationImmich.get();

      let repositoryId: string | undefined = dto.repositoryId ?? existingConfiguration?.id;
      if (repositoryId) {
        await this.repositoryService.updateRepository(repositoryId, {
          name: dto.name,
          worm: dto.worm,
          retentionPolicy: dto.retentionPolicy,
        });
      } else {
        ({
          repository: { id: repositoryId },
        } = await this.repositoryService.createRepository(
          {
            name: dto.name,
            worm: dto.worm,
            retentionPolicy: dto.retentionPolicy,
          },
          dto.backendId,
        ));
      }

      let scheduleId: string | undefined = existingConfiguration?.scheduleId;
      if (scheduleId) {
        await this.scheduleService.applyScheduleUpdate(scheduleId, {
          repositories: [repositoryId],
          cron: dto.cron,
          paused: dto.paused,
        });
      } else {
        ({
          schedule: { id: scheduleId },
        } = await this.scheduleService.createSchedule({
          name: 'Immich Backup',
          paused: dto.paused ?? false,
          cron: dto.cron,
          repositories: [repositoryId],
        }));
      }

      const configuration: ImmichRepositoryConfig = {
        dataFolders: dto.dataFolders,
        backupConfiguration: dto.backupConfiguration,
        libraries: dto.libraries,
      };

      await this.repositoryIntegrationImmich.upsert(repositoryId, scheduleId, configuration);
      await this.syncImmichRepositoryPaths(repositoryId, configuration, immichIntegration);

      this.telemetry.submitStructuredLog('Configured Immich integration', {
        repositoryId,
        scheduleId,
      });

      this.events.publish({
        type: 'IntegrationUpdate',
        integrations: await this.getIntegrationsConfig(),
      });

      return {
        repositoryId,
      };
    });
  }

  async ignoreImmichDatabaseDumpWarning(): Promise<void> {
    await this.config.ignoreImmichDatabaseDumpWarning();
  }

  async configureImmichDatabaseDump(dto: ConfigureImmichDatabaseDumpRequestDto): Promise<void> {
    const { immichIntegration } = this.moduleConfig.get();
    if (!immichIntegration) {
      throw new BadRequestException('Immich integration is not enabled.');
    }

    await immichIntegration.hooks.configureImmichDatabaseDump(dto);
  }

  async enterImmichMaintenanceRollback(dto: ImmichRollbackRequestDto): Promise<{ jwt: string }> {
    const { immichIntegration } = this.moduleConfig.get();
    if (!immichIntegration) {
      throw new BadRequestException('Immich integration is not enabled.');
    }

    return await immichIntegration.hooks.enterMaintenanceRollback(dto.repositoryId, dto.snapshotId, dto.backupFileName);
  }

  private async syncImmichRepositoryPaths(
    repositoryId: string,
    config: ImmichRepositoryConfig,
    immich: ImmichIntegration,
  ) {
    const newPaths = new Set(this.getImmichBackupPaths(config, immich));
    const currentPaths = new Set(await this.repositoryPath.get(repositoryId));

    const toAdd = newPaths.difference(currentPaths);
    const toRemove = currentPaths.difference(newPaths);

    for (const path of toRemove) {
      await this.repositoryPath.delete(repositoryId, path);
    }

    for (const path of toAdd) {
      await this.repositoryPath.create({ repositoryId, path });
    }
  }

  private getImmichBackupPaths(config: ImmichRepositoryConfig, immich: ImmichIntegration): string[] {
    const paths: string[] = [];

    for (const folder of config.dataFolders) {
      if (immich.dataFolders.includes(folder)) {
        paths.push(join(immich.dataPath, folder));
      }
    }

    if (config.backupConfiguration) {
      paths.push(this.moduleConfig.get().statePath);
    }

    for (const library of getSelectedImmichLibraries(config.libraries, immich.libraries)) {
      paths.push(...library.importPaths);
    }

    return [...new Set(paths)];
  }
}
