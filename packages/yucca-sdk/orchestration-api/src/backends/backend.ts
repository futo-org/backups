import {
  BackupStatus,
  RepositoryCreateRequestDto,
  RepositoryCreateResponseDto,
  RepositoryGetResponseDto,
  RepositoryListResponseDto,
  RepositoryScheduleRequestDto,
  RepositoryUpdateRequestDto,
  RepositoryUpdateResponseDto,
  TicketCreateRequestDto,
  TicketCreateResponseDto,
} from '@futo-org/backups-api-client';
import type { TrafficCounter } from '../proxy/resticProxy.js';
import { BackendConfiguration } from '../schema/tables/backend.table.js';

export type ResticEndpoint =
  string | { repository: string; environment: Record<string, string>; insecureTls?: boolean };

export abstract class Backend {
  constructor(protected readonly configuration: BackendConfiguration) {}

  abstract isBackupCapable(): boolean;
  abstract isMetricsCapable(): boolean;
  abstract isDeleteCapable(): boolean;

  isSignedOut(): boolean {
    return false;
  }

  async verifySession(_signal?: AbortSignal): Promise<void> {}

  abstract checkOnline(): Promise<void>;
  abstract createRepository(dto: RepositoryCreateRequestDto): Promise<RepositoryCreateResponseDto>;
  abstract updateRepository(id: string, dto: RepositoryUpdateRequestDto): Promise<RepositoryUpdateResponseDto>;
  abstract getRepository(id: string): Promise<RepositoryGetResponseDto>;
  abstract getRepositories(): Promise<RepositoryListResponseDto>;
  abstract deleteRepository(id: string): Promise<void>;
  abstract createTicket(dto: TicketCreateRequestDto): Promise<TicketCreateResponseDto>;

  abstract getResticEndpoint(id: string): Promise<ResticEndpoint>;
  abstract getTrafficCounter(id: string): Promise<TrafficCounter | undefined>;

  abstract submitMetricBackupStart(id: string): void;
  abstract submitMetricBackupEnd(id: string, status: BackupStatus, durationMs: number): void;
  abstract submitMetricRepositorySize(id: string, size: number): void;
  abstract reportSchedule(id: string, schedule: RepositoryScheduleRequestDto): Promise<void>;
  abstract submitStructuredLog(summary: string, data: object): void;
}
