import {
  BadGatewayException,
  BadRequestException,
  BeforeApplicationShutdown,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Selectable } from 'kysely';
import { createHash, randomBytes } from 'node:crypto';
import { YuccaBackend } from '../backends/yucca.backend.js';
import { REPOSITORY_DEFAULT_CLOUD_UUID } from '../const.js';
import {
  ResticEndpointCreateRequestDto,
  ResticEndpointDto,
  ResticEndpointListResponseDto,
  ResticEndpointSecretResponseDto,
} from '../dto/resticEndpoint.dto.js';
import { BackendType, InternalEvent } from '../enum.js';
import { ResticProxy } from '../proxy/resticProxy.js';
import { ResticProxyPool } from '../proxy/resticProxyPool.js';
import { BackendRepository } from '../repositories/backend.repository.js';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import { ResticEndpointRepository } from '../repositories/resticEndpoint.repository.js';
import { ResticEndpointTable } from '../schema/tables/resticEndpoint.table.js';
import { yuccaWellKnown } from '../wellKnown.js';
import { TelemetryService } from './telemetry.service.js';

const RESPAWN_DELAY_MS = 5000;

const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('hex');

const toDto = (endpoint: Selectable<ResticEndpointTable>, sizeBytes?: number): ResticEndpointDto => ({
  id: endpoint.id,
  name: endpoint.name,
  appendOnly: endpoint.appendOnly,
  repositoryId: endpoint.remoteId,
  createdAt: endpoint.createdAt.toISOString(),
  sizeBytes,
});

@Injectable()
export class ResticEndpointService implements BeforeApplicationShutdown {
  private syncing: Promise<void> = Promise.resolve();
  private watched?: ResticProxy;
  private stopping = false;

  constructor(
    private readonly logger: LoggingRepository,
    private readonly repository: ResticEndpointRepository,
    private readonly backends: BackendRepository,
    private readonly moduleConfig: ModuleConfigRepository,
    private readonly proxyPool: ResticProxyPool,
    private readonly telemetry: TelemetryService,
  ) {
    this.logger.setContext(ResticEndpointService.name);
  }

  async bootstrap() {
    await this.sync();
  }

  @OnEvent(InternalEvent.CloudBackendConnected)
  async onCloudBackendConnected() {
    await this.sync();
  }

  beforeApplicationShutdown() {
    this.stopping = true;
  }

  async getEndpoints(): Promise<ResticEndpointListResponseDto> {
    const config = this.moduleConfig.get().resticEndpoints;
    const endpoints = await this.repository.getAll();
    const sizes = await this.getRemoteSizes();

    return {
      enabled: config !== undefined,
      port: this.watched?.endpointsPort,
      publicUrl: config?.publicUrl,
      endpoints: endpoints.map((endpoint) => toDto(endpoint, sizes.get(endpoint.remoteId))),
    };
  }

  async createEndpoint(dto: ResticEndpointCreateRequestDto): Promise<ResticEndpointSecretResponseDto> {
    if (!this.moduleConfig.get().resticEndpoints) {
      throw new BadRequestException('Restic endpoints are not enabled on this instance');
    }

    const cloud = await this.getCloud();
    if (!cloud) {
      throw new BadRequestException('Connect this instance to a FUTO Backups account first');
    }

    if (await this.repository.getByName(dto.name)) {
      throw new ConflictException(`An endpoint named "${dto.name}" already exists`);
    }

    const { repository } = await cloud.backend
      .createRepository({ name: dto.name, worm: dto.appendOnly })
      .catch((error: unknown) => {
        this.logger.error('Failed to create the repository for a restic endpoint', error);
        throw new BadGatewayException('FUTO Backups could not create a repository for this endpoint');
      });

    const secret = randomBytes(32).toString('base64url');
    const endpoint = await this.repository.create({
      name: dto.name,
      secretHash: hashSecret(secret),
      remoteId: repository.id,
      appendOnly: dto.appendOnly,
    });

    this.telemetry.submitStructuredLog('Created restic endpoint', {
      endpointId: endpoint.id,
      repositoryId: repository.id,
      appendOnly: endpoint.appendOnly,
    });

    await this.sync();

    return { endpoint: toDto(endpoint, repository.metrics.sizeBytes), secret };
  }

  async rotateSecret(id: string): Promise<ResticEndpointSecretResponseDto> {
    const secret = randomBytes(32).toString('base64url');
    const endpoint = await this.repository.updateSecretHash(id, hashSecret(secret));
    if (!endpoint) {
      throw new NotFoundException('Restic endpoint not found');
    }

    this.telemetry.submitStructuredLog('Rotated restic endpoint secret', { endpointId: id });

    await this.sync();

    return { endpoint: toDto(endpoint), secret };
  }

  async removeEndpoint(id: string): Promise<void> {
    const endpoint = await this.repository.get(id);
    if (!endpoint) {
      throw new NotFoundException('Restic endpoint not found');
    }

    await this.repository.remove(id);

    this.telemetry.submitStructuredLog('Removed restic endpoint', { endpointId: id, repositoryId: endpoint.remoteId });

    await this.sync();
  }

  sync(): Promise<void> {
    this.syncing = this.syncing
      .then(() => this.push())
      .catch((error: unknown) => this.logger.error('Failed to sync restic endpoints to restic-proxy', error));

    return this.syncing;
  }

  private async push() {
    const config = this.moduleConfig.get().resticEndpoints;
    if (!config || this.stopping) {
      return;
    }

    const cloud = await this.getCloud();
    if (!cloud) {
      return;
    }

    if (!(await this.proxyPool.isAvailable())) {
      this.logger.warn('restic-proxy is not available, restic endpoints are disabled');
      return;
    }

    const baseUrl = cloud.configuration.url ?? (await yuccaWellKnown.getBaseUrl());
    const proxy = await this.proxyPool.getEndpointsProxy(`${baseUrl}/api`, config.listen);
    this.watch(proxy);

    const endpoints = await this.repository.getAll();
    proxy.endpoints(
      cloud.configuration.accessToken,
      endpoints.map(({ name, secretHash, remoteId }) => ({ name, secretHash, repositoryId: remoteId })),
    );
  }

  private watch(proxy: ResticProxy) {
    if (this.watched === proxy) {
      return;
    }

    this.watched = proxy;
    this.logger.log(`Serving restic endpoints on port ${proxy.endpointsPort}`);

    proxy.process.once('exit', () => {
      if (this.watched === proxy) {
        this.watched = undefined;
      }

      if (this.stopping) {
        return;
      }

      this.logger.warn('restic-proxy serving restic endpoints exited, restarting it');
      setTimeout(() => void this.sync(), RESPAWN_DELAY_MS).unref();
    });
  }

  private async getCloud() {
    const cloud = await this.backends.getBackend(REPOSITORY_DEFAULT_CLOUD_UUID);
    if (cloud?.configuration.type !== BackendType.Yucca || !(cloud.backend instanceof YuccaBackend)) {
      return;
    }

    return { configuration: cloud.configuration, backend: cloud.backend };
  }

  private async getRemoteSizes(): Promise<Map<string, number>> {
    const cloud = await this.getCloud();
    if (!cloud) {
      return new Map();
    }

    try {
      const { repositories } = await cloud.backend.getRepositories();
      return new Map(repositories.map((repository) => [repository.id, repository.metrics.sizeBytes]));
    } catch (error) {
      this.logger.warn('Could not fetch restic endpoint repository sizes', error);
      return new Map();
    }
  }
}
