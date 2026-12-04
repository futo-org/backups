import {
  BackupStatus,
  createRepository,
  createResticUrl,
  createSupportLogSession,
  createTicket,
  getAuth,
  getRepositories,
  getRepository,
  listConnections,
  refreshSupportLogSessionToken,
  RepositoryCreateRequestDto,
  RepositoryUpdateRequestDto,
  submitMetricBackupEnd,
  submitMetricBackupStart,
  submitMetricRepositorySize,
  submitStructuredLog,
  SupportLogSessionCreateRequestDto,
  TicketCreateRequestDto,
  TicketCreateResponseDto,
  updateRepository,
} from '@futo-org/backups-api-client';
import { BackendType, CookieName } from '../enum.js';
import type { TrafficCounter } from '../proxy/resticProxy.js';
import { ResticProxyPool } from '../proxy/resticProxyPool.js';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { BackendConfiguration } from '../schema/tables/backend.table.js';
import { yuccaWellKnown } from '../wellKnown.js';
import { Backend } from './backend.js';

export class YuccaBackend extends Backend {
  private readonly logger = LoggingRepository.create(YuccaBackend.name);
  private readonly proxyPool = new ResticProxyPool();

  constructor(protected readonly configuration: BackendConfiguration & { type: BackendType.Yucca; url?: string }) {
    super(configuration);
  }

  async getBaseUrl() {
    return this.configuration.url ?? (await yuccaWellKnown.getBaseUrl());
  }

  private async getRequestOptions() {
    return {
      baseUrl: await this.getBaseUrl(),
      headers: {
        cookie: `${CookieName.YuccaAccessToken}=${this.configuration.accessToken}`,
      },
    };
  }

  isBackupCapable(): boolean {
    return true;
  }

  isMetricsCapable(): boolean {
    return true;
  }

  isDeleteCapable(): boolean {
    return false;
  }

  async checkOnline() {
    await getAuth(await this.getRequestOptions());
  }

  async getFeatures() {
    const { features } = await getAuth(await this.getRequestOptions());
    return features;
  }

  async createSupportLogSession(dto: SupportLogSessionCreateRequestDto, signal?: AbortSignal) {
    return await createSupportLogSession(dto, { ...(await this.getRequestOptions()), signal });
  }

  async refreshSupportLogSessionToken(id: string) {
    return await refreshSupportLogSessionToken(id, await this.getRequestOptions());
  }

  async createRepository(dto: RepositoryCreateRequestDto) {
    return await createRepository(dto, await this.getRequestOptions());
  }

  async updateRepository(id: string, dto: RepositoryUpdateRequestDto) {
    return await updateRepository(id, dto, await this.getRequestOptions());
  }

  async getRepository(id: string) {
    return await getRepository(id, await this.getRequestOptions());
  }

  async getRepositories() {
    return await getRepositories(await this.getRequestOptions());
  }

  async deleteRepository() {}

  async getAuth() {
    return await getAuth(await this.getRequestOptions());
  }

  async logout() {
    const { baseUrl, headers } = await this.getRequestOptions();
    // The endpoint ends the session and then redirects the browser to the identity provider; that redirect is meaningless here.
    const response = await fetch(`${baseUrl}/api/auth/logout`, { headers, redirect: 'manual' });
    if (response.status >= 400) {
      throw new Error(`Logout failed with status ${response.status}`);
    }
  }

  async getConnections() {
    return await listConnections(await this.getRequestOptions());
  }

  async createTicket(dto: TicketCreateRequestDto): Promise<TicketCreateResponseDto> {
    return await createTicket(dto, await this.getRequestOptions());
  }

  async getResticEndpoint(id: string) {
    const requestOptions = await this.getRequestOptions();

    const proxyAvailable = await this.proxyPool.isAvailable();
    if (proxyAvailable) {
      try {
        const proxy = await this.proxyPool.getProxy(`${requestOptions.baseUrl}/api`);
        return proxy.createUrl(id, this.configuration.accessToken);
      } catch (error) {
        this.logger.warn('Falling back to a direct restic URL', error);
      }
    }

    const { url } = await createResticUrl(id, requestOptions);
    return url;
  }

  async getTrafficCounter(id: string): Promise<TrafficCounter | undefined> {
    const { baseUrl } = await this.getRequestOptions();
    const proxy = await this.proxyPool.findProxy(`${baseUrl}/api`);
    return proxy && (() => proxy.getTraffic(id));
  }

  submitMetricBackupStart(id: string): void {
    void this.getRequestOptions()
      .then((requestOptions) => submitMetricBackupStart(id, requestOptions))
      .catch((error) => this.logger.error('Failed to submit backup start metric', error));
  }

  submitMetricBackupEnd(id: string, status: BackupStatus, durationMs: number): void {
    void this.getRequestOptions()
      .then((requestOptions) => submitMetricBackupEnd(id, { durationMs, status }, requestOptions))
      .catch((error) => this.logger.error('Failed to submit backup end metric', error));
  }

  submitMetricRepositorySize(id: string, sizeBytes: number): void {
    void this.getRequestOptions()
      .then((requestOptions) => submitMetricRepositorySize(id, { sizeBytes }, requestOptions))
      .catch((error) => this.logger.error('Failed to submit repository size metric', error));
  }

  submitStructuredLog(summary: string, data: object) {
    void this.getRequestOptions()
      .then((requestOptions) => submitStructuredLog({ summary, data }, requestOptions))
      .catch((error) => this.logger.error('Failed to submit log', error));
  }
}
