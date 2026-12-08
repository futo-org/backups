export enum AuditAction {
  DeleteRepository = 'repository.delete',
  DisableWorm = 'repository.disable-worm',
}

export enum BackupNotificationFrequency {
  EveryBackup = 'every',
  StatusChange = 'change',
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
