import {
  adoptRepositories,
  ConnectionAdoptResponseDto,
  getAuth,
  oidcDeviceAuthorize,
  oidcDeviceIdentity,
  oidcDeviceToken,
} from '@futo-org/backups-api-client';
import { BadGatewayException, BadRequestException, GoneException, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { z } from 'zod';
import { YuccaBackend } from '../backends/yucca.backend.js';
import {
  MAX_SIGN_IN_REPOSITORY_IDS,
  REPLACED_SESSION_IDLE_POLL_MS,
  REPLACED_SESSION_IDLE_WAIT_MS,
  REPLACED_SESSION_LOGOUT_TIMEOUT_MS,
  REPOSITORY_DEFAULT_CLOUD_UUID,
} from '../const.js';
import { DeviceFlowIdentityPollRequestDto, DeviceFlowPollDto, DeviceFlowStartDto } from '../dto/auth.dto.js';
import { TicketCreateRequestDto, TicketCreateResponseDto } from '../dto/ticket.dto.js';
import { BackendType, CookieName, DeviceFlowFailureReason, DeviceFlowPollStatus, InternalEvent } from '../enum.js';
import { EventsGateway } from '../events/events.gateway.js';
import { BackendRepository } from '../repositories/backend.repository.js';
import { ConfigRepository } from '../repositories/config.repository.js';
import { JobRepository } from '../repositories/job.repository.js';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import { RepositoryRepository } from '../repositories/repository.repository.js';
import { isNotFoundError, isUnauthorizedError } from '../utils/errors.js';
import { yuccaWellKnown } from '../wellKnown.js';
import { CloudConfiguration, SessionService } from './session.service.js';
import { TelemetryService } from './telemetry.service.js';

type PreviousSignIn = {
  cloud?: CloudConfiguration;
  connectionId?: string;
  rejected?: boolean;
  repositoryIds: string[];
};

const RemoteRepositoryIdSchema = z.uuid();

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const requestOptionsFor = (endpoint: string, accessToken: string) => ({
  baseUrl: endpoint,
  headers: { cookie: `${CookieName.YuccaAccessToken}=${accessToken}` },
});

@Injectable()
export class AuthService {
  private readonly logger = LoggingRepository.create(AuthService.name);
  private previousSignIn?: { deviceCode: string; value: Promise<PreviousSignIn> };

  constructor(
    readonly config: ConfigRepository,
    readonly backend: BackendRepository,
    readonly moduleConfig: ModuleConfigRepository,
    readonly events: EventsGateway,
    readonly telemetry: TelemetryService,
    readonly repository: RepositoryRepository,
    readonly session: SessionService,
    readonly eventEmitter: EventEmitter2,
    readonly jobs: JobRepository,
  ) {}

  private connectionType(): string {
    return this.moduleConfig.get().immichIntegration ? 'immich' : 'standalone';
  }

  private async connectionName(): Promise<string> {
    const external = this.moduleConfig.get().externalBaseUrl;
    if (external && URL.canParse(external)) {
      return new URL(external).host;
    }

    const installationId = await this.config.getInstallationId();
    return `${this.connectionType()}-${installationId.slice(0, 8)}`;
  }

  private async cloudRepositoryIds(): Promise<string[]> {
    const repositories = await this.repository.getAll();
    return repositories
      .filter((row) => row.backendId === REPOSITORY_DEFAULT_CLOUD_UUID)
      .map((row) => row.remoteId)
      .filter((remoteId) => RemoteRepositoryIdSchema.safeParse(remoteId).success);
  }

  private getPreviousSignIn(deviceCode: string, endpoint: string): Promise<PreviousSignIn> {
    if (this.previousSignIn?.deviceCode !== deviceCode) {
      this.previousSignIn = { deviceCode, value: this.readPreviousSignIn(endpoint) };
    }

    return this.previousSignIn.value;
  }

  private async readPreviousSignIn(endpoint: string): Promise<PreviousSignIn> {
    const [cloud, repositoryIds] = await Promise.all([this.session.cloudConfiguration(), this.cloudRepositoryIds()]);
    if (!cloud) {
      return { repositoryIds };
    }

    try {
      const { connectionId } = await getAuth(requestOptionsFor(endpoint, cloud.accessToken));
      return { cloud, connectionId: connectionId ?? undefined, repositoryIds };
    } catch (error) {
      this.logger.debug('Could not read the previous FUTO Backups session', error);
      return { cloud, rejected: isUnauthorizedError(error), repositoryIds };
    }
  }

  private async revokeReplacedSession(previous: CloudConfiguration) {
    try {
      for (let waited = 0; await this.jobs.hasRunning(); waited += REPLACED_SESSION_IDLE_POLL_MS) {
        if (waited >= REPLACED_SESSION_IDLE_WAIT_MS) {
          this.logger.warn('Left the replaced FUTO Backups session signed in; a job kept using it');
          return;
        }
        await delay(REPLACED_SESSION_IDLE_POLL_MS);
      }

      await new YuccaBackend(previous).logout(AbortSignal.timeout(REPLACED_SESSION_LOGOUT_TIMEOUT_MS));
    } catch (error) {
      this.logger.warn('Could not revoke the replaced FUTO Backups session', error);
    }
  }

  private async adoptOwnRepositories(endpoint: string, accessToken: string): Promise<number> {
    const repositoryIds = await this.cloudRepositoryIds();
    if (repositoryIds.length === 0) {
      return 0;
    }

    let connectionId: string | undefined;
    let result: ConnectionAdoptResponseDto;
    try {
      const requestOptions = requestOptionsFor(endpoint, accessToken);
      const auth = await getAuth(requestOptions);
      connectionId = auth.connectionId ?? undefined;
      if (!connectionId) {
        throw new Error('The FUTO Backups session is not bound to a connection');
      }
      result = await adoptRepositories(connectionId, { repositoryIds }, requestOptions);
    } catch (error) {
      this.logger.warn(`Could not move ${repositoryIds.length} backup(s) onto this server's connection`, error);
      this.telemetry.submitStructuredLog('Repository adoption failed', { connectionId, repositoryIds, error });
      return repositoryIds.length;
    }

    const stranded = result.skipped.filter(({ reason }) => reason !== 'NOT_FOUND');
    if (result.skipped.length > 0) {
      this.logger.warn(
        `Could not move ${result.skipped.length} backup(s) onto this server's connection: ${result.skipped
          .map(({ id, reason }) => `${id} (${reason})`)
          .join(', ')}`,
      );
    }

    this.telemetry.submitStructuredLog('Adopted repositories into instance connection', {
      connectionId,
      adopted: result.adopted.length,
      skipped: result.skipped,
    });

    return stranded.length;
  }

  private async fetchBackendUserId(endpoint: string, accessToken: string): Promise<string> {
    const auth = await getAuth(requestOptionsFor(endpoint, accessToken));
    return auth.id;
  }

  private async connectBackend(endpoint: string, accessToken: string, userId: string): Promise<number> {
    await this.backend.updateBackend(REPOSITORY_DEFAULT_CLOUD_UUID, {
      type: BackendType.Yucca,
      accessToken,
      userId,
    });

    this.eventEmitter.emit(InternalEvent.CloudBackendConnected);

    const strandedRepositoryCount = await this.adoptOwnRepositories(endpoint, accessToken);
    await this.config.setStrandedRepositoryCount(strandedRepositoryCount);

    this.telemetry.submitStructuredLog('Connected FUTO Backups backend', {
      backendId: REPOSITORY_DEFAULT_CLOUD_UUID,
    });

    this.events.publish({
      type: 'BackendCreate',
      backend: {
        id: REPOSITORY_DEFAULT_CLOUD_UUID,
        type: BackendType.Yucca,
        description: 'FUTO Backups',
        isOnline: true,
        strandedRepositoryCount: strandedRepositoryCount > 0 ? strandedRepositoryCount : undefined,
      },
    });

    return strandedRepositoryCount;
  }

  async connectDeviceAuthorize(): Promise<DeviceFlowStartDto> {
    try {
      const endpoint = await yuccaWellKnown.getBaseUrl();
      return await oidcDeviceAuthorize({ baseUrl: endpoint });
    } catch (error) {
      this.telemetry.submitStructuredLog('Device flow authentication errored', { error });
      throw new BadGatewayException({
        message: 'Could not start a FUTO Backups login',
        reason: DeviceFlowFailureReason.Unknown,
      });
    }
  }

  async connectDeviceToken(dto: DeviceFlowIdentityPollRequestDto): Promise<DeviceFlowPollDto> {
    try {
      const endpoint = await yuccaWellKnown.getBaseUrl();
      const previous = await this.getPreviousSignIn(dto.deviceCode, endpoint);
      const pollResult = await oidcDeviceToken(
        {
          deviceCode: dto.deviceCode,
          connectionType: this.connectionType(),
          connectionName: await this.connectionName(),
          connectionId: previous.connectionId,
          repositoryIds:
            previous.repositoryIds.length > 0 ? previous.repositoryIds.slice(0, MAX_SIGN_IN_REPOSITORY_IDS) : undefined,
        },
        { baseUrl: endpoint },
      );

      if (pollResult.status === 'FAILURE') {
        this.telemetry.submitStructuredLog('Device flow authentication failed', { reason: pollResult.reason });
        return { status: DeviceFlowPollStatus.Failure, reason: DeviceFlowFailureReason.DeviceFlowFailed };
      }

      if (pollResult.status !== 'SUCCESS') {
        return { status: pollResult.status as DeviceFlowPollStatus };
      }

      if (!pollResult.userId) {
        throw new Error('Device flow succeeded without a user');
      }

      if (!pollResult.accessToken) {
        throw new Error('Device flow succeeded without an access token');
      }

      this.previousSignIn = undefined;
      const strandedRepositoryCount = await this.connectBackend(endpoint, pollResult.accessToken, pollResult.userId);
      if (previous.cloud && !previous.rejected && previous.cloud.accessToken !== pollResult.accessToken) {
        void this.revokeReplacedSession(previous.cloud);
      }

      const configuration = await this.session.cloudConfiguration();
      const accessToken = this.session.isRequired(configuration)
        ? await this.session.issue(pollResult.userId)
        : undefined;

      return {
        status: DeviceFlowPollStatus.Success,
        accessToken,
        backendId: REPOSITORY_DEFAULT_CLOUD_UUID,
        strandedRepositoryCount: strandedRepositoryCount > 0 ? strandedRepositoryCount : undefined,
      };
    } catch (error) {
      this.telemetry.submitStructuredLog('Device flow authentication errored', { error });
      return { status: DeviceFlowPollStatus.Failure, reason: DeviceFlowFailureReason.Unknown };
    }
  }

  async sessionDeviceAuthorize(): Promise<DeviceFlowStartDto> {
    const cloud = await this.session.cloudConfiguration();
    if (!cloud) {
      throw new BadRequestException({
        message: 'Connect this instance to a FUTO Backups account before signing in',
        reason: DeviceFlowFailureReason.NotConnected,
      });
    }

    return this.connectDeviceAuthorize();
  }

  async sessionDeviceToken(dto: DeviceFlowIdentityPollRequestDto): Promise<DeviceFlowPollDto> {
    try {
      const cloud = await this.session.cloudConfiguration();
      if (!cloud) {
        return { status: DeviceFlowPollStatus.Failure, reason: DeviceFlowFailureReason.NotConnected };
      }

      const endpoint = await yuccaWellKnown.getBaseUrl();
      const pollResult = await oidcDeviceIdentity({ deviceCode: dto.deviceCode }, { baseUrl: endpoint });

      if (pollResult.status === 'FAILURE') {
        this.telemetry.submitStructuredLog('Device flow authentication failed', { reason: pollResult.reason });
        return { status: DeviceFlowPollStatus.Failure, reason: DeviceFlowFailureReason.DeviceFlowFailed };
      }

      if (pollResult.status !== 'SUCCESS') {
        return { status: pollResult.status as DeviceFlowPollStatus };
      }

      if (!pollResult.userId) {
        throw new Error('Device flow succeeded without a user');
      }

      let claimedUserId = cloud.userId;

      if (!claimedUserId) {
        claimedUserId = await this.fetchBackendUserId(endpoint, cloud.accessToken);
        await this.backend.updateBackend(REPOSITORY_DEFAULT_CLOUD_UUID, { ...cloud, userId: claimedUserId });
      }

      if (pollResult.userId !== claimedUserId) {
        return { status: DeviceFlowPollStatus.Failure, reason: DeviceFlowFailureReason.WrongAccount };
      }

      const accessToken = this.session.isRequired(cloud) ? await this.session.issue(pollResult.userId) : undefined;

      return { status: DeviceFlowPollStatus.Success, accessToken };
    } catch (error) {
      this.telemetry.submitStructuredLog('Device flow authentication errored', { error });
      return { status: DeviceFlowPollStatus.Failure, reason: DeviceFlowFailureReason.Unknown };
    }
  }

  async createTicket(dto: TicketCreateRequestDto): Promise<TicketCreateResponseDto> {
    const localRepository = await this.repository.get(dto.repositoryId);
    if (!localRepository) {
      throw new NotFoundException('Repository not found locally');
    }

    const result = await this.backend.getBackend(localRepository.backendId);
    if (!result) {
      throw new NotFoundException('Backend not found locally');
    }

    try {
      return await result.backend.createTicket({
        action: dto.action,
        repositoryId: localRepository.remoteId,
      });
    } catch (error) {
      if (isNotFoundError(error)) {
        throw new GoneException('Repository not found remotely');
      }

      throw error;
    }
  }
}
