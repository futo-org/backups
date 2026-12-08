export enum CookieName {
  AccessToken = 'yucca-access-token',
  OidcState = 'yucca-oidc-state',
  OidcCodeVerifier = 'yucca-oidc-code-verifier',
  InviteCode = 'yucca-invite-code',
  DiscordInvite = 'yucca-discord-invite',
  FamilyInvite = 'yucca-family-invite',
  RedirectPath = 'yucca-redirect-path',
  TicketId = 'yucca-ticket-id',
  TicketToken = 'yucca-ticket-token',
}

export enum TicketAction {
  DeleteRepository = 'repository.delete',
  DisableWorm = 'repository.disable-worm',
  DeleteConnection = 'connection.delete',
}

export enum AuditAction {
  DeleteRepository = 'repository.delete',
  DisableWorm = 'repository.disable-worm',
}

export enum MetadataKey {
  Auth = 'AUTH',
  Feature = 'FEATURE',
}

export enum BackupStatus {
  Incomplete = 'incomplete',
  Complete = 'complete',
  Warn = 'warn',
  Failed = 'failed',
  Cancelled = 'cancelled',
  Skipped = 'skipped',
}

export enum BackupNotificationFrequency {
  EveryBackup = 'every',
  StatusChange = 'change',
}

export enum DeviceFlowEventType {
  Start = 'START',
  Success = 'SUCCESS',
  Failure = 'FAILURE',
}

export enum DeviceFlowFailureReason {
  Unknown = 'UNKNOWN',
  FeatureNotEnabled = 'FEATURE_NOT_ENABLED',
  Expired = 'EXPIRED',
  AccessDenied = 'ACCESS_DENIED',
  UnsupportedConnectionType = 'UNSUPPORTED_CONNECTION_TYPE',
}

export enum DeviceFlowPollStatus {
  Pending = 'PENDING',
  SlowDown = 'SLOW_DOWN',
  Success = 'SUCCESS',
  Failure = 'FAILURE',
}

export enum ConnectionAdoptSkipReason {
  NotFound = 'NOT_FOUND',
  OtherConnectionType = 'OTHER_CONNECTION_TYPE',
}

export enum DatabaseLock {
  Migrations = 67,
}
