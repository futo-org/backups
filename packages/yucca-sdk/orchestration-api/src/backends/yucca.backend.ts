import {
  type AnnouncementApp,
  BackupStatus,
  BillingCheckoutRequestDto,
  BillingPaymentFinishRequestDto,
  BillingPaymentMethodFinishRequestDto,
  BillingPaymentMethodReplaceRequestDto,
  BillingPaymentRequestDto,
  confirmBillingSubscription,
  createBillingSubscription,
  createRepository,
  createResticUrl,
  createSupportLogSession,
  createTicket,
  finishBillingPaymentMethod,
  getAuth,
  getBilling,
  getBillingCountries,
  getRepositories,
  getRepository,
  listAnnouncements,
  listConnections,
  listSpeedTestResults,
  refreshSupportLogSessionToken,
  replaceBillingPaymentMethod,
  RepositoryCreateRequestDto,
  RepositoryScheduleRequestDto,
  RepositoryUpdateRequestDto,
  startBillingCheckout,
  startBillingPaymentMethod,
  submitMetricBackupEnd,
  submitMetricBackupStart,
  submitMetricRepositorySize,
  submitStructuredLog,
  SupportLogSessionCreateRequestDto,
  TicketCreateRequestDto,
  TicketCreateResponseDto,
  updateRepository,
  updateRepositorySchedule,
} from '@futo-org/backups-api-client';
import { BackendType, CookieName } from '../enum.js';
import type { TrafficCounter } from '../proxy/resticProxy.js';
import { ResticProxyPool } from '../proxy/resticProxyPool.js';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { BackendConfiguration } from '../schema/tables/backend.table.js';
import { clientHeaders } from '../utils/clientHeaders.js';
import { CloudSignedOutError, isUnauthorizedError } from '../utils/errors.js';
import { yuccaWellKnown } from '../wellKnown.js';
import { Backend } from './backend.js';

type RequestOptions = { baseUrl: string; headers: { cookie: string } };

const revokedAccessTokens = new Set<string>();
const SESSION_CHECK_TIMEOUT_MS = 10_000;
const SCHEDULE_REPORT_TIMEOUT_MS = 30_000;

export class YuccaBackend extends Backend {
  private readonly logger = LoggingRepository.create(YuccaBackend.name);
  private readonly proxyPool = new ResticProxyPool();

  constructor(protected readonly configuration: BackendConfiguration & { type: BackendType.Yucca; url?: string }) {
    super(configuration);
  }

  async getBaseUrl() {
    return this.configuration.url ?? (await yuccaWellKnown.getBaseUrl());
  }

  private async getRequestOptions(): Promise<RequestOptions> {
    return {
      baseUrl: await this.getBaseUrl(),
      headers: {
        cookie: `${CookieName.YuccaAccessToken}=${this.configuration.accessToken}`,
      },
    };
  }

  private async request<T>(call: (options: RequestOptions) => Promise<T>): Promise<T> {
    if (this.isSignedOut()) {
      throw new CloudSignedOutError();
    }

    try {
      return await call(await this.getRequestOptions());
    } catch (error) {
      if (!isUnauthorizedError(error)) {
        throw error;
      }

      this.markSignedOut();
      throw new CloudSignedOutError();
    }
  }

  private markSignedOut() {
    if (this.isSignedOut()) {
      return;
    }

    revokedAccessTokens.add(this.configuration.accessToken);
    this.logger.warn('FUTO Backups rejected the stored session; log in again to resume backups');
  }

  private submit(failure: string, call: (options: RequestOptions) => Promise<unknown>) {
    void this.request(call).catch((error) => {
      if (!(error instanceof CloudSignedOutError)) {
        this.logger.error(failure, error);
      }
    });
  }

  isSignedOut(): boolean {
    return revokedAccessTokens.has(this.configuration.accessToken);
  }

  async verifySession(signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(SESSION_CHECK_TIMEOUT_MS);
    try {
      await this.request((options) =>
        getAuth({ ...options, signal: signal ? AbortSignal.any([signal, timeout]) : timeout }),
      );
    } catch (error) {
      if (error instanceof CloudSignedOutError) {
        throw error;
      }
      signal?.throwIfAborted();
    }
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
    await this.getAuth();
  }

  async getFeatures() {
    const { features } = await this.getAuth();
    return features;
  }

  createSupportLogSession(dto: SupportLogSessionCreateRequestDto, signal?: AbortSignal) {
    return this.request((options) => createSupportLogSession(dto, { ...options, signal }));
  }

  refreshSupportLogSessionToken(id: string) {
    return this.request((options) => refreshSupportLogSessionToken(id, options));
  }

  createRepository(dto: RepositoryCreateRequestDto) {
    return this.request((options) => createRepository(dto, options));
  }

  updateRepository(id: string, dto: RepositoryUpdateRequestDto) {
    return this.request((options) => updateRepository(id, dto, options));
  }

  getRepository(id: string) {
    return this.request((options) => getRepository(id, options));
  }

  getRepositories() {
    return this.request((options) => getRepositories(options));
  }

  async deleteRepository() {}

  getAuth() {
    return this.request((options) => getAuth(options));
  }

  async logout() {
    if (this.isSignedOut()) {
      return;
    }

    const { baseUrl, headers } = await this.getRequestOptions();
    // The endpoint ends the session and then redirects the browser to the identity provider; that redirect is meaningless here.
    const response = await fetch(`${baseUrl}/api/auth/logout`, {
      headers: { ...clientHeaders(), ...headers },
      redirect: 'manual',
    });
    if (response.status >= 400) {
      throw new Error(`Logout failed with status ${response.status}`);
    }
  }

  async getAnnouncements(app: AnnouncementApp, signal?: AbortSignal) {
    if (this.isSignedOut()) {
      return listAnnouncements(app, { baseUrl: await this.getBaseUrl(), signal });
    }
    return this.request((options) => listAnnouncements(app, { ...options, signal }));
  }

  getConnections() {
    return this.request((options) => listConnections(options));
  }

  getSpeedTestResults() {
    return this.request((options) => listSpeedTestResults(options));
  }

  getBilling() {
    return this.request((options) => getBilling(options));
  }

  getBillingCountries() {
    return this.request((options) => getBillingCountries(options));
  }

  startCheckout(dto: BillingCheckoutRequestDto) {
    return this.request((options) => startBillingCheckout(dto, options));
  }

  createSubscription(dto: BillingPaymentRequestDto) {
    return this.request((options) => createBillingSubscription(dto, options));
  }

  confirmSubscription(dto: BillingPaymentFinishRequestDto) {
    return this.request((options) => confirmBillingSubscription(dto, options));
  }

  startPaymentMethod() {
    return this.request((options) => startBillingPaymentMethod(options));
  }

  replacePaymentMethod(dto: BillingPaymentMethodReplaceRequestDto) {
    return this.request((options) => replaceBillingPaymentMethod(dto, options));
  }

  finishPaymentMethod(dto: BillingPaymentMethodFinishRequestDto) {
    return this.request((options) => finishBillingPaymentMethod(dto, options));
  }

  createTicket(dto: TicketCreateRequestDto): Promise<TicketCreateResponseDto> {
    return this.request((options) => createTicket(dto, options));
  }

  async getResticEndpoint(id: string) {
    if (this.isSignedOut()) {
      throw new CloudSignedOutError();
    }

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

    const { url } = await this.request((options) => createResticUrl(id, options));
    return url;
  }

  async getTrafficCounter(id: string): Promise<TrafficCounter | undefined> {
    const { baseUrl } = await this.getRequestOptions();
    const proxy = await this.proxyPool.findProxy(`${baseUrl}/api`);
    return proxy && (() => proxy.getTraffic(id));
  }

  submitMetricBackupStart(id: string): void {
    this.submit('Failed to submit backup start metric', (options) => submitMetricBackupStart(id, options));
  }

  submitMetricBackupEnd(id: string, status: BackupStatus, durationMs: number): void {
    this.submit('Failed to submit backup end metric', (options) =>
      submitMetricBackupEnd(id, { durationMs, status }, options),
    );
  }

  submitMetricRepositorySize(id: string, sizeBytes: number): void {
    this.submit('Failed to submit repository size metric', (options) =>
      submitMetricRepositorySize(id, { sizeBytes }, options),
    );
  }

  async reportSchedule(id: string, schedule: RepositoryScheduleRequestDto): Promise<void> {
    await this.request((options) =>
      updateRepositorySchedule(id, schedule, { ...options, signal: AbortSignal.timeout(SCHEDULE_REPORT_TIMEOUT_MS) }),
    );
  }

  submitStructuredLog(summary: string, data: object) {
    this.submit('Failed to submit log', (options) => submitStructuredLog({ summary, data }, options));
  }
}
