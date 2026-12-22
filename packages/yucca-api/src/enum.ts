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

export enum AdminCookieName {
  Sub = 'yucca-admin-sub',
  AccessToken = 'yucca-admin-access-token',
  OidcState = 'yucca-admin-oidc-state',
  OidcCodeVerifier = 'yucca-admin-oidc-code-verifier',
  CliLogin = 'yucca-admin-cli-login',
}

// Audiences of the JWTs this service mints for the CLI login flow.
export enum JwtAudience {
  // One-time authorization code handed to the loopback redirect (short TTL).
  CliCode = 'yucca-admin-cli-code',
  // CLI session token sent as `Authorization: Bearer`.
  Cli = 'yucca-admin-cli',
  BillingIpConfirmation = 'yucca-billing-ip-confirmation',
}

export enum MetadataKey {
  Auth = 'AUTH',
  Feature = 'FEATURE',
  Scope = 'SCOPE',
}

export enum ApiTokenScope {
  AccountRead = 'account:read',
  RepositoriesRead = 'repositories:read',
  RepositoriesWrite = 'repositories:write',
  MetricsWrite = 'metrics:write',
  ConnectionsRead = 'connections:read',
  ConnectionsWrite = 'connections:write',
  NotificationsRead = 'notifications:read',
  NotificationsWrite = 'notifications:write',
  BillingRead = 'billing:read',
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

export enum DatabaseLock {
  Migrations = 67,
  BillingJobs = 621,
  UserBilling = 926,
  BillingSubscriptionSync = 1337,
  BillingStatementSync = 150_526,
  BackupOverdue = 4242,
  BillingNotices = 1984,
  StorageOfferEmails = 1985,
}

export enum BillingStaffAction {
  OpenProvider = 'open_provider',
  Resync = 'resync',
  CancelAtPeriodEnd = 'cancel_at_period_end',
  CancelNow = 'cancel_now',
  Reactivate = 'reactivate',
  ResendStatement = 'resend_statement',
}

export enum SpeedTestDirection {
  Upload = 'upload',
  Download = 'download',
}

export enum SpeedTestTrigger {
  Manual = 'manual',
  Automatic = 'automatic',
}

export enum SpeedTestState {
  Queued = 'queued',
  Ready = 'ready',
  Running = 'running',
  Finished = 'finished',
  Cancelled = 'cancelled',
  Expired = 'expired',
}

export enum SpeedTestRefusalReason {
  AlreadyQueued = 'already_queued',
  Cooldown = 'cooldown',
  QueueFull = 'queue_full',
  NotNeeded = 'not_needed',
}
