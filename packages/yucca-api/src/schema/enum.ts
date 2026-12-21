export enum AuditAction {
  DeleteRepository = 'repository.delete',
  DisableWorm = 'repository.disable-worm',
  LiftFamilyWait = 'family.lift-wait',
  BillingAdmin = 'billing.admin',
}

export enum BackupNotificationFrequency {
  EveryBackup = 'every',
  StatusChange = 'change',
}

export enum WebhookDeliveryStatus {
  Pending = 'pending',
  Succeeded = 'succeeded',
  Failed = 'failed',
}

export enum WebhookDisabledReason {
  User = 'user',
  Failing = 'failing',
}

export enum BackupStatus {
  Incomplete = 'incomplete',
  Complete = 'complete',
  Warn = 'warn',
  Failed = 'failed',
  Cancelled = 'cancelled',
  Skipped = 'skipped',
}

export enum TicketAction {
  DeleteRepository = 'repository.delete',
  DisableWorm = 'repository.disable-worm',
  DeleteConnection = 'connection.delete',
}

export enum BillingInactiveReason {
  PaymentFailed = 'payment_failed',
  Cancelled = 'cancelled',
}

export enum BillingProviderName {
  Stripe = 'stripe',
  Fake = 'fake',
}

export enum BillingRoute {
  ProviderMerchant = 'provider_merchant',
  SelfManaged = 'self_managed',
}

export enum BillingStatus {
  New = 'new',
  Active = 'active',
  Inactive = 'inactive',
}

export enum BillingNoticeKind {
  CreditsLow = 'credits_low',
  CreditsExhausted = 'credits_exhausted',
  AllowanceExceeded = 'allowance_exceeded',
  Enabled = 'enabled',
  Reminder = 'reminder',
  PaymentFailed = 'payment_failed',
  PaymentPaused = 'payment_paused',
  CancellationScheduled = 'cancellation_scheduled',
  CancellationEnded = 'cancellation_ended',
}

export enum BillingEvidenceSource {
  Customer = 'customer',
  Provider = 'provider',
}
