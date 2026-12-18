import { ResticRepositoryDoesNotExistError, ResticWrongPasswordError } from '@futo-org/restic-wrapper';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Updateable } from 'kysely';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { ResticEndpoint } from '../backends/backend.js';
import { FilesystemListingRequestDto, FilesystemListingResponseDto } from '../dto/filesystem.dto.js';
import {
  GetSnapshotResponseDto,
  JobResponseDto,
  ListSnapshotsResponseDto,
  LocalRepositoryDto,
  RepositoryCheckImportResponseDto,
  RepositoryConfigurationDto,
  RepositoryCreateRequestDto,
  RepositoryCreateResponseDto,
  RepositoryImportRequestDto,
  RepositoryInspectResponseDto,
  RepositoryListResponseDto,
  RepositoryMetricsDto,
  RepositoryPrimaryBackendReconfigureRequestDto,
  RepositorySnapshotRestoreFromPointRequestDto,
  RepositorySnapshotRestoreRequestDto,
  RepositorySyncDeletionResponseDto,
  RepositoryUpdateRequestDto,
  RepositoryUpdateResponseDto,
  RepositoryWithMetricsDto,
} from '../dto/repository.dto.js';
import { BackendType, JobName, RepositoryUnreadableReason } from '../enum.js';
import { EventsGateway } from '../events/events.gateway.js';
import type { TrafficCounter } from '../proxy/resticProxy.js';
import { BackendRepository } from '../repositories/backend.repository.js';
import { ConfigRepository, ResticKey, ResticPlacement, toResticPassword } from '../repositories/config.repository.js';
import { JobRepository } from '../repositories/job.repository.js';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import { RepositoryRepository } from '../repositories/repository.repository.js';
import { RepositoryLocalMetricsRepository } from '../repositories/repositoryLocalMetrics.repository.js';
import { RepositoryPathRepository } from '../repositories/repositoryPath.repository.js';
import { ResticRepository } from '../repositories/restic.repository.js';
import { RepositoryLocalMetricsTable } from '../schema/tables/repositoryLocalMetrics.table.js';
import { type BackupJobs, deriveBackupState } from '../utils/backupState.js';
import {
  assertWritable,
  CloudSignedOutError,
  isNotFoundError,
  ScopedExcludesUnsupportedError,
} from '../utils/errors.js';
import { hasExclusions } from '../utils/exclude.js';
import { DEFAULT_RETENTION_POLICY } from '../utils/restic.js';
import { ScheduleService } from './schedule.service.js';
import { TelemetryService } from './telemetry.service.js';

const RECOVERY_KEY_PATTERN = /^[a-f0-9]{64}$/;

@Injectable()
export class RepositoryService {
  constructor(
    private readonly events: EventsGateway,
    private readonly backend: BackendRepository,
    private readonly config: ConfigRepository,
    private readonly jobs: JobRepository,
    private readonly restic: ResticRepository,
    private readonly repository: RepositoryRepository,
    private readonly repositoryPath: RepositoryPathRepository,
    private readonly repositoryLocalMetrics: RepositoryLocalMetricsRepository,
    private readonly telemetry: TelemetryService,
    private readonly logger: LoggingRepository,
    private readonly moduleConfig: ModuleConfigRepository,
    private readonly schedules: ScheduleService,
  ) {
    this.logger.setContext(RepositoryService.name);
  }

  async getBackendOrThrow(backendId: string) {
    const result = await this.backend.getBackend(backendId);
    if (!result) {
      throw new NotFoundException('Backend not found locally');
    }
    return result;
  }

  private async assertExclusionsSupported(dto: RepositoryUpdateRequestDto) {
    if (hasExclusions(dto) && !(await this.restic.supportsScopedExcludes())) {
      throw new ScopedExcludesUnsupportedError();
    }
  }

  private async getLocalRepository(
    id: string,
    configuration?: RepositoryConfigurationDto,
    metrics?: RepositoryMetricsDto,
    backupJobs?: BackupJobs,
  ): Promise<Pick<LocalRepositoryDto, 'configuration' | 'metrics' | 'backupState'>> {
    if (!configuration) {
      const [paths, repository] = await Promise.all([this.repositoryPath.get(id), this.repository.get(id)]);
      if (!repository) {
        throw new NotFoundException('Repository not found locally');
      }

      const { retentionPolicy, restoreOnly, excludePaths, excludePatterns } = repository;
      configuration = { paths, excludePaths, excludePatterns, retentionPolicy, restoreOnly };
    }

    metrics ??= await this.repositoryLocalMetrics.get(id);
    if (!backupJobs) {
      const jobs = await this.jobs.getBackupJobs(id);
      backupJobs = jobs.get(id) ?? {};
    }

    return {
      metrics,
      configuration,
      backupState: deriveBackupState(backupJobs, metrics),
    };
  }

  async createRepository(dto: RepositoryCreateRequestDto, backendId?: string): Promise<RepositoryCreateResponseDto> {
    await this.assertExclusionsSupported(dto);

    if (!backendId) {
      const backends = await this.backend.getBackends();
      backendId = backends[0].id;
    }

    const { backend, configuration } = await this.getBackendOrThrow(backendId);
    const { repository: remote } = await backend.createRepository(dto);
    const id = randomUUID();

    const endpoint = await backend.getResticEndpoint(remote.id);
    const placement = { siteCode: remote.siteCode, storageClusterCode: remote.storageClusterCode };
    const key = await this.config.deriveEncryptionKey(`repository-${remote.id}`);
    await this.restic.init(endpoint, key, placement);

    const retentionPolicy = dto.retentionPolicy === undefined ? DEFAULT_RETENTION_POLICY : dto.retentionPolicy;
    const excludePaths = dto.excludePaths ?? [];
    const excludePatterns = dto.excludePatterns ?? [];

    await this.repository.create({
      id,
      remoteId: remote.id,
      name: remote.name,
      backendId,
      retentionPolicy,
      excludePaths,
      excludePatterns,
      siteCode: remote.siteCode,
      storageClusterCode: remote.storageClusterCode,
    });

    const paths = dto.paths ?? [];
    for (const path of paths) {
      await this.repositoryPath.create({ repositoryId: id, path });
    }

    const repository: LocalRepositoryDto = {
      ...(await this.getLocalRepository(id, {
        paths,
        excludePaths,
        excludePatterns,
        retentionPolicy,
        restoreOnly: false,
      })),
      ...remote,
      id,
      backends: {
        primary: {
          id: backendId,
          online: true,
          type: configuration.type,
        },
        secondary: [],
      },
    };

    this.telemetry.submitStructuredLog('Created repository', {
      repositoryId: remote.id,
      backendId,
    });

    this.events.publish({
      type: 'RepositoryCreate',
      repository,
    });

    return {
      repository,
    };
  }

  async getRepositories(): Promise<RepositoryListResponseDto> {
    const backends = await this.backend.getBackends();
    const repositories: LocalRepositoryDto[] = [];

    const backendsById = Object.fromEntries(backends.map((backend) => [backend.id, backend]));
    const remoteRepositories: Record<string, Record<string, RepositoryWithMetricsDto>> = {};

    for (const { id: backendId, backend } of backends) {
      remoteRepositories[backendId] = {};

      try {
        const { repositories: list } = await backend.getRepositories();

        for (const repository of list) {
          remoteRepositories[backendId][repository.id] = repository;
        }
      } catch (error) {
        if (!(error instanceof CloudSignedOutError)) {
          this.logger.error(`Backend ${backendId} threw`, error);
        }
      }
    }

    const localRepositories = await this.repository.getAll();
    const localPaths = await this.repositoryPath.getAll();
    const localMetrics = await this.repositoryLocalMetrics.getAll();
    const backupJobs = await this.jobs.getBackupJobs();

    for (const {
      id,
      remoteId,
      name,
      backendId,
      retentionPolicy,
      restoreOnly,
      excludePaths,
      excludePatterns,
      siteCode,
      storageClusterCode,
    } of localRepositories) {
      const remoteRepository = remoteRepositories[backendId][remoteId];

      const configuration: RepositoryConfigurationDto = {
        paths: localPaths.filter((entry) => entry.repositoryId === id).map(({ path }) => path),
        excludePaths,
        excludePatterns,
        retentionPolicy,
        restoreOnly,
      };

      const metrics = localMetrics.get(id);

      if (remoteRepository) {
        if (
          remoteRepository.name !== name ||
          remoteRepository.siteCode !== siteCode ||
          remoteRepository.storageClusterCode !== storageClusterCode
        ) {
          await this.repository.update(id, {
            name: remoteRepository.name,
            siteCode: remoteRepository.siteCode,
            storageClusterCode: remoteRepository.storageClusterCode,
          });
        }
        repositories.push({
          ...remoteRepository,
          id,
          ...(await this.getLocalRepository(id, configuration, metrics, backupJobs.get(id) ?? {})),
          backends: {
            primary: {
              id: backendId,
              type: backendsById[backendId].configuration.type,
              online: true,
            },
            secondary: [],
          },
        });

        delete remoteRepositories[backendId][remoteId];
      } else {
        repositories.push({
          id,
          name: name ?? 'Unknown',
          worm: false,
          siteCode,
          storageClusterCode,
          ...(await this.getLocalRepository(id, configuration, metrics, backupJobs.get(id) ?? {})),
          backends: {
            primary: {
              id: backendId,
              type: backendsById[backendId].configuration.type,
              online: false,
            },
            secondary: [],
          },
        });
      }
    }

    for (const [backendId, list] of Object.entries(remoteRepositories)) {
      for (const remoteRepository of Object.values(list)) {
        repositories.push({
          ...remoteRepository,
          backends: {
            primary: {
              id: backendId,
              type: backendsById[backendId].configuration.type,
              online: true,
            },
            secondary: [],
          },
        });
      }
    }

    return {
      repositories,
    };
  }

  async inspectRepositories(backendId?: string): Promise<RepositoryInspectResponseDto> {
    const { repositories } = await this.getRepositories();
    const list = repositories.filter(
      (repository) =>
        !repository.configuration &&
        repository.backends &&
        (!backendId || repository.backends.primary.id === backendId) &&
        this.isImportable(repository, repository.backends.primary.type),
    );

    const snapshots = await Promise.allSettled(
      list.map(async (repository) => {
        const { endpoint, key, placement } = await this.getResticParameters({
          backendId: repository.backends!.primary.id,
          remoteId: repository.id,
        });
        return this.restic.snapshots(endpoint, key, placement);
      }),
    );

    return {
      repositories: list.map((repository, idx) => ({
        ...repository,
        snapshots:
          snapshots[idx].status === 'fulfilled'
            ? snapshots[idx].value.map((snapshot) => this.mapSnapshot(snapshot))
            : undefined,
      })),
    };
  }

  private mapSnapshot({ summary, ...snapshot }: Awaited<ReturnType<ResticRepository['snapshots']>>[number]) {
    return {
      ...snapshot,
      time: snapshot.time.toISOString(),
      summary: summary
        ? {
            filesNew: summary.files_new,
            filesChanged: summary.files_changed,
            filesUnmodified: summary.files_unmodified,
            totalFiles: summary.total_files_processed,
            totalBytes: summary.total_bytes_processed,
            dataAdded: summary.data_added,
          }
        : undefined,
    };
  }

  async updateRepository(
    id: string,
    dto: RepositoryUpdateRequestDto,
    backendId?: string,
  ): Promise<RepositoryUpdateResponseDto> {
    await this.assertExclusionsSupported(dto);

    let remoteId: string;
    if (backendId) {
      remoteId = id;
    } else {
      const localRepository = await this.repository.get(id);
      if (!localRepository) {
        throw new NotFoundException('Repository not found locally');
      }

      ({ backendId, remoteId } = localRepository);
    }

    const { backend, configuration } = await this.getBackendOrThrow(backendId);

    let remote;
    if (dto.name || dto.worm !== undefined) {
      ({ repository: remote } = await backend.updateRepository(remoteId, dto));
    } else {
      ({ repository: remote } = await backend.getRepository(remoteId));
    }

    if (dto.paths) {
      const currentPaths = new Set(await this.repositoryPath.get(id));
      const requestedPaths = new Set(dto.paths);
      const removedPaths = currentPaths.difference(requestedPaths);
      const newPaths = requestedPaths.difference(currentPaths);

      for (const path of removedPaths) {
        await this.repositoryPath.delete(id, path);
      }

      for (const path of newPaths) {
        await this.repositoryPath.create({
          repositoryId: id,
          path,
        });
      }
    }

    const previous = await this.repository.get(id);
    await this.repository.update(id, {
      name: remote.name,
      retentionPolicy: dto.retentionPolicy,
      restoreOnly: dto.restoreOnly,
      excludePaths: dto.excludePaths,
      excludePatterns: dto.excludePatterns,
    });

    const metrics = await this.repositoryLocalMetrics.get(id);

    const repository: LocalRepositoryDto = {
      ...remote,
      id,
      ...(await this.getLocalRepository(id, undefined, metrics)),
      backends: {
        primary: {
          id: backendId,
          type: configuration.type,
          online: true,
        },
        secondary: [],
      },
    };

    this.telemetry.submitStructuredLog('Updated repository', {
      repositoryId: id,
    });

    this.events.publish({
      type: 'RepositoryUpdate',
      repositoryId: id,
      repository,
    });

    if (dto.restoreOnly !== undefined && dto.restoreOnly !== previous?.restoreOnly) {
      await this.schedules.onRestoreOnlyChanged(id, dto.restoreOnly);
    }

    return {
      repository,
    };
  }

  async deleteRepository(id: string): Promise<void> {
    await this.jobs.cancelAll(id);
    await this.repository.delete(id);

    this.telemetry.submitStructuredLog('Deleted repository', {
      repositoryId: id,
    });

    this.events.publish({
      type: 'RepositoryDelete',
      repositoryId: id,
    });
  }

  async syncDeletion(id: string): Promise<RepositorySyncDeletionResponseDto> {
    const localRepository = await this.repository.get(id);
    if (!localRepository) {
      return { deleted: true };
    }

    const { backend } = await this.getBackendOrThrow(localRepository.backendId);

    try {
      await backend.getRepository(localRepository.remoteId);
      return { deleted: false };
    } catch (error) {
      if (!isNotFoundError(error)) {
        throw error;
      }
    }

    await this.deleteRepository(id);
    return { deleted: true };
  }

  async getResticParameters(
    repository: string | { backendId: string; remoteId: string },
  ): Promise<{ endpoint: ResticEndpoint; key: ResticKey; placement: ResticPlacement; traffic?: TrafficCounter }> {
    let backendId: string;
    let remoteId: string;
    let localId: string | undefined;
    let password: string | null = null;
    let siteCode: string | null = null;
    let storageClusterCode: string | null = null;
    if (typeof repository === 'string') {
      const localRepository = await this.repository.get(repository);
      if (!localRepository) {
        throw new NotFoundException('Repository not found locally');
      }

      localId = localRepository.id;
      backendId = localRepository.backendId;
      remoteId = localRepository.remoteId;
      siteCode = localRepository.siteCode;
      storageClusterCode = localRepository.storageClusterCode;
      password = localRepository.password;
    } else {
      ({ backendId, remoteId } = repository);
    }

    const { backend, configuration } = await this.getBackendOrThrow(backendId);
    if ((!siteCode || !storageClusterCode) && configuration.type === BackendType.Yucca) {
      const { repository: remote } = await backend.getRepository(remoteId);
      siteCode = remote.siteCode;
      storageClusterCode = remote.storageClusterCode;
      if (localId) {
        await this.repository.update(localId, { siteCode, storageClusterCode });
      }
    }
    const endpoint = await backend.getResticEndpoint(remoteId);
    const key = password ?? (await this.config.deriveEncryptionKey(`repository-${remoteId}`));
    const traffic = await backend.getTrafficCounter(remoteId);

    return { endpoint, key, placement: { siteCode, storageClusterCode }, traffic };
  }

  async updateLocalMetrics(
    id: string,
    options: {
      resticParameters?: {
        endpoint: ResticEndpoint;
        key: ResticKey;
        placement: ResticPlacement;
      };
      additionalMetrics?: Updateable<RepositoryLocalMetricsTable>;
      signal?: AbortSignal;
    },
  ): Promise<void> {
    const metrics: Updateable<RepositoryLocalMetricsTable> = {
      ...options.additionalMetrics,
    };

    try {
      if (options.resticParameters) {
        const { endpoint, key, placement } = options.resticParameters;
        try {
          const { total_size } = await this.restic.stats(endpoint, key, placement, options.signal);
          metrics.sizeBytes = total_size;
        } catch (error) {
          this.telemetry.submitStructuredLog('Failed to read repository stats', {
            repositoryId: id,
            error,
          });
        }
      }

      if (Object.keys(metrics).length === 0) {
        return;
      }

      const updatedMetrics = await this.repositoryLocalMetrics.save(id, metrics);

      this.events.publish({
        type: 'RepositoryUpdate',
        repositoryId: id,
        repository: {
          metrics: updatedMetrics,
        },
      });

      if (metrics.sizeBytes) {
        const repository = await this.repository.get(id);
        if (!repository) {
          return; // removed during process
        }

        const { backendId, remoteId } = repository;
        const { backend } = await this.getBackendOrThrow(backendId);

        if (backend.isMetricsCapable()) {
          backend.submitMetricRepositorySize(remoteId, metrics.sizeBytes);
        }

        // ... in the future, this should push to all mirrors too
      }
    } catch (error) {
      this.telemetry.submitStructuredLog('Failed to update repository metrics', {
        repositoryId: id,
        error,
      });
    }
  }

  private async getWritableRepository(id: string) {
    const repository = await this.repository.get(id);
    if (!repository) {
      throw new NotFoundException('Repository not found locally');
    }

    assertWritable(repository);
    return repository;
  }

  async createBackup(id: string): Promise<JobResponseDto> {
    await this.getWritableRepository(id);

    const paths = await this.repositoryPath.get(id);
    if (paths.length === 0) {
      throw new BadRequestException('Missing configuration paths');
    }

    return { jobId: await this.jobs.queue({ name: JobName.RepositoryBackup, data: { repositoryId: id } }) };
  }

  async pruneRepository(id: string): Promise<JobResponseDto> {
    const repository = await this.getWritableRepository(id);

    if (!repository.retentionPolicy) {
      throw new BadRequestException('No retention policy configured for this repository');
    }

    return { jobId: await this.jobs.queue({ name: JobName.RepositoryPrune, data: { repositoryId: id } }) };
  }

  async checkImportRepository(id: string, backendId: string): Promise<RepositoryCheckImportResponseDto> {
    const { endpoint, key, placement } = await this.getResticParameters({ backendId, remoteId: id });

    try {
      await this.restic.snapshots(endpoint, key, placement);

      return {
        readable: true,
      };
    } catch (error) {
      if (error instanceof ResticWrongPasswordError) {
        return { readable: false, reason: RepositoryUnreadableReason.WrongKey };
      }

      if (error instanceof ResticRepositoryDoesNotExistError) {
        return { readable: false, reason: RepositoryUnreadableReason.NotARepository };
      }

      this.logger.warn(`Import check could not read repository ${id}`, error);
      return { readable: false, reason: RepositoryUnreadableReason.Unknown };
    }
  }

  async importRepository(
    id: string,
    backendId: string,
    dto: RepositoryImportRequestDto,
  ): Promise<RepositoryCreateResponseDto> {
    this.telemetry.submitStructuredLog('Running repository import', {
      repositoryId: id,
      backendId,
      withKey: dto.key !== undefined,
    });

    try {
      const { configuration, backend } = await this.getBackendOrThrow(backendId);
      const { repository: remote } = await backend.getRepository(id);
      if (!this.isImportable(remote, configuration.type)) {
        throw new BadRequestException('Immich can only import Immich backups');
      }
      const imported = await this.repository.getByBackend(backendId);
      if (imported.some(({ remoteId }) => remoteId === remote.id)) {
        throw new BadRequestException('This backup is already added.');
      }

      const localId = randomUUID();

      const endpoint = await backend.getResticEndpoint(remote.id);
      const placement = { siteCode: remote.siteCode, storageClusterCode: remote.storageClusterCode };
      const password = dto.key ? await this.findPassword(endpoint, placement, remote.id, dto.key) : null;
      const key = password ?? (await this.config.deriveEncryptionKey(`repository-${remote.id}`));
      if (!password) {
        await this.restic.keyList(endpoint, key, placement);
      }

      let paths: string[] = [];
      try {
        const snapshots = await this.restic.snapshots(endpoint, key, placement);
        snapshots.sort((a, b) => +b.time - +a.time);
        paths = snapshots[0].paths;
      } catch (error) {
        this.telemetry.submitStructuredLog('Failed to infer backup paths during import', {
          repositoryId: id,
          backendId,
          error,
        });
      }

      await this.repository.create({
        id: localId,
        remoteId: remote.id,
        name: remote.name,
        backendId,
        retentionPolicy: DEFAULT_RETENTION_POLICY,
        restoreOnly: dto.restoreOnly ?? false,
        siteCode: remote.siteCode,
        storageClusterCode: remote.storageClusterCode,
        password,
      });

      const repository: LocalRepositoryDto = {
        ...(await this.getLocalRepository(localId, {
          paths,
          excludePaths: [],
          excludePatterns: [],
          retentionPolicy: DEFAULT_RETENTION_POLICY,
          restoreOnly: dto.restoreOnly ?? false,
        })),
        ...remote,
        id: localId,
        backends: {
          primary: {
            id: backendId,
            online: true,
            type: configuration.type,
          },
          secondary: [],
        },
      };

      this.telemetry.submitStructuredLog('Finished repository import', {
        repositoryId: id,
        backendId,
      });

      this.events.publish({
        type: 'RepositoryCreate',
        repository,
      });

      return {
        repository,
      };
    } catch (error) {
      this.telemetry.submitStructuredLog('Finished repository import', {
        repositoryId: id,
        backendId,
        error,
      });

      throw error;
    }
  }

  private isImportable({ connectionType }: { connectionType?: string }, backendType: BackendType) {
    return (
      !this.moduleConfig.get().immichIntegration || backendType === BackendType.Local || connectionType === 'immich'
    );
  }

  private async findPassword(endpoint: ResticEndpoint, placement: ResticPlacement, remoteId: string, key: string) {
    const candidates = [key];
    const recoveryKey = key.replaceAll(/\s/g, '').toLowerCase();
    if (RECOVERY_KEY_PATTERN.test(recoveryKey)) {
      const derived = await this.config.deriveEncryptionKey(`repository-${remoteId}`, recoveryKey);
      candidates.unshift(toResticPassword(derived));
    }

    for (const candidate of candidates) {
      try {
        await this.restic.keyList(endpoint, candidate, placement);
        return candidate;
      } catch (error) {
        if (!(error instanceof ResticWrongPasswordError)) {
          throw error;
        }
      }
    }

    throw new BadRequestException('This key does not open the repository');
  }

  async reconfigureRepositoryPrimaryBackend(
    id: string,
    dto: RepositoryPrimaryBackendReconfigureRequestDto,
  ): Promise<RepositoryCreateResponseDto> {
    const local = await this.repository.get(id);
    if (!local) {
      throw new NotFoundException('Repository not found locally');
    }

    const { backend, configuration } = await this.getBackendOrThrow(dto.backendId);

    let name = local.name ?? (this.moduleConfig.get().immichIntegration ? 'Immich' : 'Restored Repository');
    try {
      const { backend: previous } = await this.getBackendOrThrow(local.backendId);
      const { repository: previousRemote } = await previous.getRepository(local.remoteId);
      name = previousRemote.name;
    } catch (error) {
      this.logger.warn(
        `Could not read the name of repository ${local.remoteId} from backend ${local.backendId}`,
        error,
      );
    }

    const { repository: remote } = await backend.createRepository({
      name,
      worm: false,
    });

    const endpoint = await backend.getResticEndpoint(remote.id);
    const placement = { siteCode: remote.siteCode, storageClusterCode: remote.storageClusterCode };
    const key = await this.config.deriveEncryptionKey(`repository-${remote.id}`);
    await this.restic.init(endpoint, key, placement);

    await this.repository.update(id, {
      remoteId: remote.id,
      name: remote.name,
      backendId: dto.backendId,
      siteCode: remote.siteCode,
      storageClusterCode: remote.storageClusterCode,
      password: null,
      restoreOnly: false,
    });

    const { id: _, ...repository }: LocalRepositoryDto = {
      ...(await this.getLocalRepository(id)),
      ...remote,
      backends: {
        primary: {
          id: dto.backendId,
          online: true,
          type: configuration.type,
        },
        secondary: [],
      },
    };

    this.events.publish({
      type: 'RepositoryUpdate',
      repositoryId: id,
      repository,
    });

    return {
      repository: {
        id,
        ...repository,
      },
    };
  }

  async getSnapshots(id: string): Promise<ListSnapshotsResponseDto> {
    const { endpoint, key, placement } = await this.getResticParameters(id);
    const snapshots = await this.restic.snapshots(endpoint, key, placement);

    return {
      snapshots: snapshots.map((snapshot) => this.mapSnapshot(snapshot)),
    };
  }

  async getSnapshot(repositoryId: string, snapshotId: string): Promise<GetSnapshotResponseDto> {
    const { endpoint, key, placement } = await this.getResticParameters(repositoryId);
    const snapshots = await this.restic.snapshot(endpoint, key, placement, snapshotId);

    return { snapshot: this.mapSnapshot(snapshots[0]) };
  }

  async restoreSnapshot(
    repositoryId: string,
    snapshotId: string,
    dto: RepositorySnapshotRestoreRequestDto,
  ): Promise<JobResponseDto> {
    const repository = await this.repository.get(repositoryId);
    if (repository?.restoreOnly && !dto.target?.trim()) {
      throw new BadRequestException('Choose a folder to restore a restore-only repository into');
    }

    return this.queueRestore(repositoryId, snapshotId, dto);
  }

  async restoreSnapshotInPlace(repositoryId: string, snapshotId: string): Promise<JobResponseDto> {
    return this.queueRestore(repositoryId, snapshotId, {});
  }

  private async queueRestore(
    repositoryId: string,
    snapshotId: string,
    options: RepositorySnapshotRestoreRequestDto,
  ): Promise<JobResponseDto> {
    return {
      jobId: await this.jobs.queue({
        name: JobName.RepositoryRestore,
        data: { repositoryId, snapshotId, options },
      }),
    };
  }

  async restoreFromPoint(
    repositoryId: string,
    snapshotId: string,
    backendId: string,
    dto: RepositorySnapshotRestoreFromPointRequestDto,
  ): Promise<JobResponseDto> {
    const jobId = await this.jobs.queueUnlessActive({
      name: JobName.RepositoryRestoreFromPoint,
      data: {
        repositoryId,
        snapshotId,
        backendId,
        options: dto,
      },
    });
    if (!jobId) {
      throw new BadRequestException('A restore is already in progress');
    }

    return { jobId };
  }

  async forgetSnapshot(id: string, snapshotId: string): Promise<void> {
    await this.getWritableRepository(id);

    const jobId = await this.jobs.queue({
      name: JobName.RepositorySnapshotForget,
      data: { repositoryId: id, snapshotId },
    });

    await this.jobs.wait(jobId);
  }

  async getSnapshotListing(
    id: string,
    snapshotId: string,
    dto: FilesystemListingRequestDto,
  ): Promise<FilesystemListingResponseDto> {
    const path = dto.path ?? '/';

    try {
      const { endpoint, key, placement } = await this.getResticParameters(id);
      const files = await this.restic.ls(endpoint, key, placement, snapshotId, path);

      return {
        parent: dirname(path),
        path,
        items: files
          .filter((file) => file.message_type === 'node')
          .filter((file) => file.path !== path)
          .map((file) => ({
            path: file.path,
            isDirectory: file.type === 'dir',
          })),
      };
    } catch (error) {
      this.telemetry.submitStructuredLog('Failed to get repository snapshot listing', {
        repositoryId: id,
        snapshotId,
        error,
      });

      throw error;
    }
  }
}
