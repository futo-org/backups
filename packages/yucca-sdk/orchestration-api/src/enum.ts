export enum CookieName {
  NextUrl = 'sdk-next',
  OidcState = 'sdk-oidc-state',
  OidcCodeVerifier = 'sdk-oidc-code-verifier',
  SessionToken = 'sdk-session',
  YuccaAccessToken = 'yucca-access-token',
  YuccaOidcState = 'yucca-oidc-state',
  YuccaOidcCodeVerifier = 'yucca-oidc-code-verifier',
}

export enum ImmichCookie {
  MaintenanceToken = 'immich_maintenance_token',
}

export enum TicketAction {
  DeleteRepository = 'repository.delete',
  DisableWorm = 'repository.disable-worm',
}

export enum ConfigurationKey {
  EncryptionKey = 'encryption-key',
  OnboardedKey = 'onboarded-key',
  Telemetry = 'telemetry',
  SkippedOnboardingExtraConfig = 'skipped-onboarding-extra-config',
  IgnoredImmichDatabaseDumpWarning = 'ignored-immich-database-dump-warning',
  ResticOptionRestConnections = 'restic-o-rest-connections',
  SessionSecret = 'session-secret',
  StatePath = 'state-path',
  Throttle = 'throttle',
  SupportMode = 'support-mode',
  RestoreAwaitingContinue = 'restore-awaiting-continue',
  InstallationId = 'installation-id',
}

export enum ConnectionsSource {
  Override = 'override',
  WellKnown = 'well-known',
  Cores = 'cores',
}

export enum MetadataKey {
  PublicRoute = 'public-route',
  SessionOnly = 'session-only',
  JobConfig = 'job-config',
}

export enum BackendType {
  Yucca = 'yucca',
  Local = 'local',
  S3 = 's3',
}

export enum TaskStatus {
  Incomplete = 'incomplete',
  Complete = 'complete',
  Warn = 'warn',
  Failed = 'failed',
  Cancelled = 'cancelled',
}

export enum JobName {
  RepositoryBackup = 'repository-backup',
  RepositoryPrune = 'repository-prune',
  RepositoryRestore = 'repository-restore',
  RepositoryRestoreFromPoint = 'repository-restore-from-point',
  RepositorySnapshotForget = 'repository-snapshot-forget',
  RepositorySyncMetrics = 'repository-sync-metrics',
}

export enum JobStatus {
  Queued = 'queued',
  Running = 'running',
  Complete = 'complete',
  Warn = 'warn',
  Failed = 'failed',
  Cancelled = 'cancelled',
  Incomplete = 'incomplete',
}

export enum InternalEvent {
  ModuleConfigUpdated = 'yucca.moduleConfig.updated',
  CloudBackendConnected = 'yucca.cloudBackend.connected',
}

export enum RepositoryUnreadableReason {
  WrongKey = 'wrong-key',
  NotARepository = 'not-a-repository',
  Unknown = 'unknown',
}

export enum DeviceFlowFailureReason {
  NotConnected = 'NOT_CONNECTED',
  DeviceFlowFailed = 'DEVICE_FLOW_FAILED',
  WrongAccount = 'WRONG_ACCOUNT',
  Unknown = 'UNKNOWN',
}

export enum DeviceFlowPollStatus {
  Pending = 'PENDING',
  SlowDown = 'SLOW_DOWN',
  Success = 'SUCCESS',
  Failure = 'FAILURE',
}

export enum BootstrapStatus {
  NotReady = 'not-ready',
  Ready = 'ready',
  Error = 'error',
}

export enum TelemetryLevel {
  Full = 'full',
  None = 'none',
}

export enum BillingStatus {
  New = 'new',
  Active = 'active',
  Inactive = 'inactive',
}

export enum BillingRoute {
  ProviderMerchant = 'provider_merchant',
  SelfManaged = 'self_managed',
}

export enum BillingInactiveReason {
  PaymentFailed = 'payment_failed',
  Cancelled = 'cancelled',
}

export enum BillingPaymentStatus {
  Active = 'active',
  RequiresAction = 'requires_action',
}

export enum BillingPaymentMethodStatus {
  Replaced = 'replaced',
  RequiresAction = 'requires_action',
}
