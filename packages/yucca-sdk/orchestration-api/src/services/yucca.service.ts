import { Injectable } from '@nestjs/common';
import { EventsGateway, GatewayEvent } from '../events/events.gateway.js';
import type { DatabaseHooks, ImmichIntegration } from '../moduleConfig.js';
import { JobRepository } from '../repositories/job.repository.js';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import { getDatabaseBackupFileName } from '../utils/restic.js';
import { BootstrapService } from './bootstrap.service.js';
import { ConfigService } from './config.service.js';
import { RepositoryService } from './repository.service.js';
import { ResticEndpointService } from './resticEndpoint.service.js';
import { ScheduleService } from './schedule.service.js';
import { SpeedTestService } from './speedTest.service.js';

@Injectable()
export class YuccaService {
  constructor(
    private readonly moduleConfig: ModuleConfigRepository,
    private readonly events: EventsGateway,
    private readonly repositoryService: RepositoryService,
    private readonly jobs: JobRepository,
    private readonly schedules: ScheduleService,
    private readonly config: ConfigService,
    private readonly resticEndpoints: ResticEndpointService,
    private readonly logger: LoggingRepository,
    private readonly bootstrap: BootstrapService,
    private readonly speedTests: SpeedTestService,
  ) {
    this.logger.setContext(YuccaService.name);
  }

  setExternalBaseUrl(externalBaseUrl: string) {
    this.moduleConfig.update({ externalBaseUrl });
  }

  setDatabaseHooks(databaseHooks: DatabaseHooks) {
    this.moduleConfig.update({ databaseHooks });
  }

  setImmichIntegration(immichIntegration: ImmichIntegration) {
    this.moduleConfig.update({ immichIntegration });
  }

  withLeadershipPaused<T>(work: () => Promise<T>): Promise<T> {
    return this.bootstrap.withLeadershipPaused(work);
  }

  emit(event: GatewayEvent) {
    this.events.emit(event);
    this.speedTests.onPeerEvent(event);
    this.settle(`Failed to apply ${event.type} from another instance`, [
      this.jobs.onEvent(event),
      this.schedules.onEvent(event),
      this.config.onEvent(event),
      this.resticEndpoints.onEvent(event),
    ]).catch((error: unknown) => this.logger.warn(`Failed to apply ${event.type} from another instance`, error));
  }

  reconcile() {
    return this.settle('Failed to reconcile with the other instances', [
      this.jobs.reconcile(),
      this.schedules.reconcile(),
      this.config.reload(),
      this.resticEndpoints.sync(),
      this.speedTests.reconcile(),
    ]);
  }

  private async settle(message: string, tasks: Promise<void>[]) {
    for (const result of await Promise.allSettled(tasks)) {
      if (result.status === 'rejected') {
        this.logger.warn(message, result.reason);
      }
    }
  }

  async restoreSnapshotInplace(repositoryId: string, snapshotId: string) {
    const { snapshot } = await this.repositoryService.getSnapshot(repositoryId, snapshotId);
    const { databaseHooks } = this.moduleConfig.get();
    const immichBackupFileName = databaseHooks && getDatabaseBackupFileName(snapshot.tags, databaseHooks.tagName);

    const { jobId } = await this.repositoryService.restoreSnapshotInPlace(repositoryId, snapshotId);

    return {
      jobId,
      task: this.jobs.wait(jobId),
      immichBackupFileName,
    };
  }
}
