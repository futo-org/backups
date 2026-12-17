import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Backend } from '../backends/backend.js';
import { createBackend } from '../backends/createBackend.js';
import { describeS3Backend, S3Backend, S3BackendConfiguration } from '../backends/s3.backend.js';
import { assertS3Endpoint, normalizeS3Endpoint, normalizeS3Prefix, S3RequestError } from '../backends/s3.client.js';
import { YuccaBackend } from '../backends/yucca.backend.js';
import { REPOSITORY_DEFAULT_CLOUD_UUID } from '../const.js';
import {
  BackendBillingResponseDto,
  BackendDeleteRequestDto,
  BackendFeaturesResponseDto,
  BackendReferencesResponseDto,
  BackendResponseDto,
  BackendsResponseDto,
  BackendUsageResponseDto,
  CreateLocalBackendRequestDto,
  CreateS3BackendRequestDto,
} from '../dto/backend.dto.js';
import { BackendType } from '../enum.js';
import { EventsGateway } from '../events/events.gateway.js';
import { BackendRepository } from '../repositories/backend.repository.js';
import { JobRepository } from '../repositories/job.repository.js';
import { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import { RepositoryRepository } from '../repositories/repository.repository.js';
import { RepositoryIntegrationImmichRepository } from '../repositories/repositoryIntegrationImmich.repository.js';
import { ScheduleRepository } from '../repositories/schedule.repository.js';
import { RepositoryService } from './repository.service.js';
import { ScheduleService } from './schedule.service.js';
import type { Session } from './session.service.js';
import { TelemetryService } from './telemetry.service.js';

@Injectable()
export class BackendService {
  constructor(
    private readonly repository: BackendRepository,
    private readonly events: EventsGateway,
    private readonly telemetry: TelemetryService,
    private readonly repositories: RepositoryRepository,
    private readonly repositoryService: RepositoryService,
    private readonly schedules: ScheduleRepository,
    private readonly scheduleService: ScheduleService,
    private readonly integrationImmich: RepositoryIntegrationImmichRepository,
    private readonly jobs: JobRepository,
    private readonly moduleConfig: ModuleConfigRepository,
  ) {}

  async getBackends(): Promise<BackendsResponseDto> {
    const backends = await this.repository.getBackends();

    const instances = backends.map((backend) => createBackend(backend.configuration));
    const statuses = await Promise.all(
      instances.map((instance) => {
        const check =
          instance instanceof YuccaBackend
            ? instance.getAuth().then(({ email }) => ({ email, error: undefined }))
            : instance.checkOnline().then(() => ({ email: undefined, error: undefined }));
        return check.catch((error) => ({ email: undefined, error }));
      }),
    );
    const webUrls = await Promise.all(instances.map((instance) => this.getWebUrl(instance)));

    return {
      backends: backends.map((backend, idx) => ({
        id: backend.id,
        type: backend.configuration.type,
        description:
          backend.configuration.type === BackendType.Yucca
            ? backend.configuration.url || 'FUTO Backups'
            : backend.configuration.type === BackendType.Local
              ? backend.configuration.path
              : describeS3Backend(backend.configuration),
        isOnline: statuses[idx].error === undefined,
        signedOut: instances[idx].isSignedOut(),
        error: statuses[idx].error,
        email: statuses[idx].email,
        webUrl: webUrls[idx],
      })),
    };
  }

  private async getWebUrl(instance: Backend) {
    if (!(instance instanceof YuccaBackend)) {
      return;
    }

    try {
      return await instance.getBaseUrl();
    } catch {
      return;
    }
  }

  async isCloudFeatureEnabled(feature: string): Promise<boolean> {
    const { features } = await this.getFeatures();
    return features[feature] === true;
  }

  async getFeatures(): Promise<BackendFeaturesResponseDto> {
    const cloud = await this.repository.getBackend(REPOSITORY_DEFAULT_CLOUD_UUID);
    if (!(cloud?.backend instanceof YuccaBackend)) {
      return { features: {} };
    }

    return { features: await cloud.backend.getFeatures() };
  }

  async getUsage(): Promise<BackendUsageResponseDto> {
    const cloud = await this.repository.getBackend(REPOSITORY_DEFAULT_CLOUD_UUID);
    if (!(cloud?.backend instanceof YuccaBackend)) {
      return { billableBytes: 0 };
    }

    const { connections } = await cloud.backend.getConnections();
    return { billableBytes: connections.reduce((sum, { billableBytes }) => sum + billableBytes, 0) };
  }

  async getBilling(): Promise<BackendBillingResponseDto> {
    const cloud = await this.repository.getBackend(REPOSITORY_DEFAULT_CLOUD_UUID);
    if (!(cloud?.backend instanceof YuccaBackend)) {
      return { billing: null };
    }

    const { enabled, startsAt, started, estimate } = await cloud.backend.getBilling();
    if (!enabled) {
      return { billing: { startsAt: null, started: false, estimate: null } };
    }

    return {
      billing: {
        startsAt,
        started,
        estimate: estimate && { amount: estimate.amount, currency: estimate.currency },
      },
    };
  }

  async createLocalBackend(dto: CreateLocalBackendRequestDto): Promise<BackendResponseDto> {
    const { id } = await this.repository.updateBackend(randomUUID(), {
      type: BackendType.Local,
      path: dto.path,
    });

    const backend = {
      type: BackendType.Local,
      id,
      description: dto.path,
      isOnline: true,
    };

    this.telemetry.submitStructuredLog('Created backend', {
      backendId: id,
      type: BackendType.Local,
    });

    this.events.publish({
      type: 'BackendCreate',
      backend,
    });

    return { backend };
  }

  async createS3Backend(dto: CreateS3BackendRequestDto): Promise<BackendResponseDto> {
    const configuration: S3BackendConfiguration = {
      type: BackendType.S3,
      endpoint: normalizeS3Endpoint(dto.endpoint),
      region: dto.region,
      bucket: dto.bucket,
      prefix: normalizeS3Prefix(dto.prefix),
      accessKeyId: dto.accessKeyId,
      secretAccessKey: dto.secretAccessKey,
      connectionType: this.moduleConfig.get().immichIntegration ? 'immich' : 'standalone',
    };

    try {
      assertS3Endpoint(configuration.endpoint);
      await new S3Backend(configuration).checkOnline();
    } catch (error) {
      throw new BadRequestException(explainS3Error(error));
    }

    const { id } = await this.repository.updateBackend(randomUUID(), configuration);
    const backend = {
      type: BackendType.S3,
      id,
      description: describeS3Backend(configuration),
      isOnline: true,
    };

    this.telemetry.submitStructuredLog('Created backend', {
      backendId: id,
      type: BackendType.S3,
    });

    this.events.publish({
      type: 'BackendCreate',
      backend,
    });

    return { backend };
  }

  async getBackendReferences(id: string): Promise<BackendReferencesResponseDto> {
    const { references } = await this.collectReferences(id);
    return references;
  }

  async deleteBackend(
    id: string,
    { deleteData, detachSchedules }: BackendDeleteRequestDto,
    session?: Session,
  ): Promise<void> {
    const { backend, repositories, references } = await this.collectReferences(id);

    if (backend instanceof YuccaBackend && session?.apiKeyId) {
      throw new ForbiddenException('Sign in to FUTO Backups to unlink the account; an API key cannot');
    }

    if (references.immichIntegration) {
      throw new ConflictException('The Immich integration backs up to this backend; move it to another backend first');
    }

    if (references.schedules.length > 0 && !detachSchedules) {
      const names = references.schedules.map(({ name }) => `"${name}"`).join(', ');
      throw new ConflictException(`Backend is used by backup schedules ${names}; detach them first`);
    }

    if (deleteData && !references.canDeleteData) {
      throw new BadRequestException('This backend cannot delete repository data');
    }

    if (await this.jobs.isRestoringFromBackend(id)) {
      throw new ConflictException('A restore from this backend is in progress; wait for it to finish');
    }

    const repositoryIds = new Set(repositories.map((repository) => repository.id));
    for (const { id: scheduleId } of references.schedules) {
      const schedule = await this.schedules.get(scheduleId);
      if (!schedule) {
        continue;
      }
      const remaining = schedule.repositories.filter((repositoryId) => !repositoryIds.has(repositoryId));
      await this.scheduleService.applyScheduleUpdate(scheduleId, { repositories: remaining });
    }

    for (const repository of repositories) {
      await this.jobs.cancelAll(repository.id);
      if (deleteData) {
        await backend.deleteRepository(repository.remoteId);
      }
      await this.repositoryService.deleteRepository(repository.id);
    }

    await this.repository.deleteBackend(id);

    if (backend instanceof YuccaBackend) {
      await backend.logout().catch((error) => this.telemetry.submitStructuredLog('Unlink logout failed', { error }));
    }

    this.telemetry.submitStructuredLog('Deleted backend', {
      backendId: id,
      repositories: repositories.length,
      detachedSchedules: references.schedules.length,
      deleteData,
    });

    this.events.publish({
      type: 'BackendDelete',
      backendId: id,
    });
  }

  private async collectReferences(id: string) {
    const result = await this.repository.getBackend(id);
    if (!result) {
      throw new NotFoundException('Backend not found');
    }

    const repositories = await this.repositories.getByBackend(id);
    const repositoryIds = repositories.map((repository) => repository.id);
    const [schedules, integration] = await Promise.all([
      this.schedules.getByRepositories(repositoryIds),
      this.integrationImmich.get(),
    ]);

    const references: BackendReferencesResponseDto = {
      repositories: repositories.map((repository) => ({ id: repository.id, name: repository.name ?? 'Unknown' })),
      schedules,
      immichIntegration: integration !== undefined && repositoryIds.includes(integration.id),
      canDeleteData: result.backend.isDeleteCapable(),
    };

    return { backend: result.backend, repositories, references };
  }
}

const S3_REGION_ERRORS = new Set([
  'AuthorizationHeaderMalformed',
  'PermanentRedirect',
  'IllegalLocationConstraintException',
]);

export const explainS3Error = (error: unknown) => {
  if (error instanceof S3RequestError) {
    if (error.status === 404 || error.code === 'NoSuchBucket') {
      return 'That bucket does not exist. Check the bucket name.';
    }
    if (error.code && S3_REGION_ERRORS.has(error.code)) {
      return 'The bucket is in a different region. Check the region.';
    }
    if (error.status === 401 || error.status === 403) {
      return 'Those keys were not accepted. Check the access key ID and secret access key.';
    }
    return `The storage returned an error (HTTP ${error.status}).`;
  }
  if (error instanceof TypeError) {
    return 'Could not reach that endpoint. Check the address.';
  }
  return error instanceof Error ? error.message : String(error);
};
