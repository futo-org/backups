import {
  BadGatewayException,
  BadRequestException,
  BeforeApplicationShutdown,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Interval } from '@nestjs/schedule';
import { Selectable } from 'kysely';
import { createHash, randomBytes } from 'node:crypto';
import { YuccaBackend } from '../backends/yucca.backend.js';
import { REPOSITORY_DEFAULT_CLOUD_UUID } from '../const.js';
import {
  ResticEndpointCreateRequestDto,
  ResticEndpointDto,
  ResticEndpointListResponseDto,
  ResticEndpointRepositoryListResponseDto,
  ResticEndpointSecretResponseDto,
} from '../dto/resticEndpoint.dto.js';
import { BackendType, InternalEvent } from '../enum.js';
import { EventsGateway, GatewayEvent } from '../events/events.gateway.js';
import { ResticProxy } from '../proxy/resticProxy.js';
import { ResticProxyPool } from '../proxy/resticProxyPool.js';
import { BackendRepository } from '../repositories/backend.repository.js';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import { RepositoryRepository } from '../repositories/repository.repository.js';
import { ResticEndpointRepository } from '../repositories/resticEndpoint.repository.js';
import { ResticEndpointTable } from '../schema/tables/resticEndpoint.table.js';
import { isNotFoundError } from '../utils/errors.js';
import { yuccaWellKnown } from '../wellKnown.js';
import { TelemetryService } from './telemetry.service.js';

const RETRY_INITIAL_DELAY_MS = 5000;
const RETRY_MAX_DELAY_MS = 5 * 60 * 1000;
const SIZE_REPORT_INTERVAL_MS = 60 * 60 * 1000;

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
  private creating: Promise<unknown> = Promise.resolve();
  private watched?: ResticProxy;
  private retry?: NodeJS.Timeout;
  private retryDelayMs = RETRY_INITIAL_DELAY_MS;
  private stopping = false;

  constructor(
    private readonly logger: LoggingRepository,
    private readonly repository: ResticEndpointRepository,
    private readonly backends: BackendRepository,
    private readonly backupRepositories: RepositoryRepository,
    private readonly moduleConfig: ModuleConfigRepository,
    private readonly proxyPool: ResticProxyPool,
    private readonly telemetry: TelemetryService,
    private readonly events: EventsGateway,
  ) {
    this.logger.setContext(ResticEndpointService.name);
  }

  async bootstrap() {
    await this.sync();
    void this.reportSizes();
  }

  // Nothing else measures a repository written through an endpoint: its restic password never reaches this
  // instance, so the backup jobs' `restic stats` cannot run on it. A repository whose backups another client
  // reports (it has a last backup) keeps that client's figure.
  @Interval(SIZE_REPORT_INTERVAL_MS)
  async reportSizes() {
    if (!this.moduleConfig.get().resticEndpoints || !this.moduleConfig.hasLock() || this.stopping) {
      return;
    }

    try {
      const cloud = await this.getCloud();
      const endpoints = await this.repository.getAll();
      if (!cloud || endpoints.length === 0) {
        return;
      }

      const { repositories } = await cloud.backend.getRepositories();
      const unreported = new Set(repositories.filter(({ metrics }) => !metrics.lastBackup).map(({ id }) => id));

      for (const { remoteId } of endpoints.filter(({ remoteId }) => unreported.has(remoteId))) {
        try {
          const sizeBytes = await cloud.backend.getPackedDataSize(remoteId);
          cloud.backend.submitMetricRepositorySize(remoteId, sizeBytes);
        } catch (error) {
          this.logger.warn(`Could not measure the size of restic endpoint repository ${remoteId}`, error);
        }
      }
    } catch (error) {
      this.logger.warn('Could not report restic endpoint repository sizes', error);
    }
  }

  @OnEvent(InternalEvent.CloudBackendConnected)
  async onCloudBackendConnected() {
    await this.sync();
  }

  async onEvent(event: GatewayEvent) {
    if (event.type === 'ResticEndpointsUpdate' || event.type === 'BackendCreate') {
      await this.sync();
    }
  }

  beforeApplicationShutdown() {
    this.stopping = true;
    clearTimeout(this.retry);
    this.retry = undefined;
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

  createEndpoint(dto: ResticEndpointCreateRequestDto): Promise<ResticEndpointSecretResponseDto> {
    const created = this.creating.then(() => this.create(dto));
    this.creating = created.catch(() => {});
    return created;
  }

  private async create(dto: ResticEndpointCreateRequestDto): Promise<ResticEndpointSecretResponseDto> {
    const cloud = await this.requireCloud();

    if (await this.repository.getByName(dto.name)) {
      throw new ConflictException(`An endpoint named "${dto.name}" already exists`);
    }

    const repository = dto.repositoryId
      ? await this.getAttachableRepository(cloud.backend, dto.repositoryId)
      : await this.createRepository(cloud.backend, dto);

    const secret = randomBytes(32).toString('base64url');
    const endpoint = await this.repository.create({
      name: dto.name,
      secretHash: hashSecret(secret),
      remoteId: repository.id,
      appendOnly: repository.worm,
    });

    this.telemetry.submitStructuredLog('Created restic endpoint', {
      endpointId: endpoint.id,
      repositoryId: repository.id,
      appendOnly: endpoint.appendOnly,
      existingRepository: dto.repositoryId !== undefined,
    });

    this.events.publish({ type: 'ResticEndpointsUpdate' });
    await this.sync();

    return { endpoint: toDto(endpoint, repository.metrics.sizeBytes), secret };
  }

  async getAttachableRepositories(): Promise<ResticEndpointRepositoryListResponseDto> {
    const cloud = await this.requireCloud();
    const unavailable = await this.getUnavailableRemoteIds();

    const [{ repositories }, { connections }, auth] = await Promise.all([
      cloud.backend.getRepositories(),
      cloud.backend.getConnections(),
      cloud.backend.getAuth(),
    ]).catch((error: unknown) => {
      this.logger.error('Failed to list repositories for restic endpoints', error);
      throw new BadGatewayException('FUTO Backups could not list your repositories');
    });

    const connectionNames = new Map(connections.map(({ id, name }) => [id, name]));

    return {
      repositories: repositories
        .filter(({ id }) => !unavailable.has(id))
        .map((repository) => ({
          id: repository.id,
          name: repository.name,
          appendOnly: repository.worm,
          sizeBytes: repository.metrics.sizeBytes,
          connectionName: connectionNames.get(repository.connectionId),
          connectionType: repository.connectionType,
          thisInstance: repository.connectionId === auth.connectionId,
        }))
        .toSorted((a, b) => Number(b.thisInstance) - Number(a.thisInstance) || a.name.localeCompare(b.name)),
    };
  }

  private async createRepository(backend: YuccaBackend, dto: ResticEndpointCreateRequestDto) {
    const { repository } = await backend
      .createRepository({ name: dto.name, worm: dto.appendOnly })
      .catch((error: unknown) => {
        this.logger.error('Failed to create the repository for a restic endpoint', error);
        throw new BadGatewayException('FUTO Backups could not create a repository for this endpoint');
      });

    return repository;
  }

  private async getAttachableRepository(backend: YuccaBackend, id: string) {
    const attached = await this.repository.getByRemoteId(id);
    if (attached) {
      throw new ConflictException(`This repository is already served by the endpoint "${attached.name}"`);
    }

    const backups = await this.getBackupRemoteIds();
    if (backups.has(id)) {
      throw new BadRequestException('This repository holds the backups of this instance and cannot be served');
    }

    const { repository } = await backend.getRepository(id).catch((error: unknown) => {
      if (isNotFoundError(error)) {
        throw new NotFoundException('Repository not found');
      }

      this.logger.error('Failed to look up the repository for a restic endpoint', error);
      throw new BadGatewayException('FUTO Backups could not look up this repository');
    });

    return repository;
  }

  private async getUnavailableRemoteIds() {
    const endpoints = await this.repository.getAll();
    const backups = await this.getBackupRemoteIds();
    return new Set([...backups, ...endpoints.map(({ remoteId }) => remoteId)]);
  }

  private async getBackupRemoteIds() {
    const repositories = await this.backupRepositories.getAll();
    return new Set(
      repositories
        .filter(({ backendId }) => backendId === REPOSITORY_DEFAULT_CLOUD_UUID)
        .map(({ remoteId }) => remoteId),
    );
  }

  private async requireCloud() {
    if (!this.moduleConfig.get().resticEndpoints) {
      throw new BadRequestException('Restic endpoints are not enabled on this instance');
    }

    const cloud = await this.getCloud();
    if (!cloud) {
      throw new BadRequestException('Connect this instance to a FUTO Backups account first');
    }

    return cloud;
  }

  async rotateSecret(id: string): Promise<ResticEndpointSecretResponseDto> {
    const secret = randomBytes(32).toString('base64url');
    const endpoint = await this.repository.updateSecretHash(id, hashSecret(secret));
    if (!endpoint) {
      throw new NotFoundException('Restic endpoint not found');
    }

    this.telemetry.submitStructuredLog('Rotated restic endpoint secret', { endpointId: id });

    this.events.publish({ type: 'ResticEndpointsUpdate' });
    await this.revoke();

    return { endpoint: toDto(endpoint), secret };
  }

  async removeEndpoint(id: string): Promise<void> {
    const endpoint = await this.repository.get(id);
    if (!endpoint) {
      throw new NotFoundException('Restic endpoint not found');
    }

    await this.repository.remove(id);

    this.telemetry.submitStructuredLog('Removed restic endpoint', { endpointId: id, repositoryId: endpoint.remoteId });

    this.events.publish({ type: 'ResticEndpointsUpdate' });
    await this.revoke();
  }

  async sync(): Promise<void> {
    try {
      await this.enqueuePush();
    } catch (error) {
      await this.failClosed(error);
    }
  }

  private async revoke() {
    try {
      await this.enqueuePush();
    } catch (error) {
      await this.failClosed(error);
      throw new ServiceUnavailableException(
        'The change was saved, but restic endpoints are offline until the listener can be updated',
      );
    }
  }

  private enqueuePush(): Promise<void> {
    const pushed = this.syncing.then(() => this.push());
    this.syncing = pushed.catch(() => {});
    return pushed;
  }

  private async failClosed(error: unknown) {
    this.logger.error(
      'Failed to sync restic endpoints to restic-proxy, stopping the listener until it succeeds',
      error,
    );
    await this.stopWatched();
    this.scheduleRetry();
  }

  private scheduleRetry() {
    if (this.stopping || this.retry) {
      return;
    }

    const delayMs = this.retryDelayMs;
    this.retryDelayMs = Math.min(delayMs * 2, RETRY_MAX_DELAY_MS);
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.sync();
    }, delayMs);
    this.retry.unref();
  }

  private async stopWatched() {
    const proxy = this.watched;
    this.watched = undefined;
    await proxy?.stop();
  }

  private async push() {
    const config = this.moduleConfig.get().resticEndpoints;
    if (!config || this.stopping) {
      return;
    }

    const cloud = await this.getCloud();
    if (!cloud) {
      await this.stopWatched();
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
    this.retryDelayMs = RETRY_INITIAL_DELAY_MS;
  }

  private watch(proxy: ResticProxy) {
    if (this.watched === proxy) {
      return;
    }

    this.watched = proxy;
    this.logger.log(`Serving restic endpoints on port ${proxy.endpointsPort}`);

    proxy.process.once('exit', () => {
      if (this.watched !== proxy || this.stopping) {
        return;
      }

      this.watched = undefined;
      this.logger.warn('restic-proxy serving restic endpoints exited, restarting it');
      this.scheduleRetry();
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
