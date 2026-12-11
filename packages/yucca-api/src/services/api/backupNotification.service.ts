import { type BackupOutcome, renderBackupStatusEmail } from '@common/emails';
import { EmailRepository } from '@common/server/email';
import { LoggerRepository } from '@common/server/otel';
import { Injectable, NotFoundException } from '@nestjs/common';
import { DateTime, Duration } from 'luxon';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { BackupNotificationPreferencesDto, BackupNotificationSettingsDto } from 'src/dto/api/backupNotification.dto.js';
import { apiEnv } from 'src/env.api.js';
import {
  BackupNotificationPreferences,
  BackupNotificationRepository,
} from 'src/repositories/backupNotification.repository.js';
import { ConnectionRepository } from 'src/repositories/connection.repository.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { BackupNotificationFrequency, BackupStatus } from 'src/schema/enum.js';

export const DEFAULT_BACKUP_NOTIFICATIONS: BackupNotificationPreferences = {
  onSuccess: false,
  onWarning: false,
  onFailure: true,
  frequency: BackupNotificationFrequency.StatusChange,
};

const OUTCOMES: Partial<
  Record<BackupStatus, { outcome: BackupOutcome; enabled: keyof BackupNotificationPreferences }>
> = {
  [BackupStatus.Complete]: { outcome: 'success', enabled: 'onSuccess' },
  [BackupStatus.Warn]: { outcome: 'warning', enabled: 'onWarning' },
  [BackupStatus.Failed]: { outcome: 'failure', enabled: 'onFailure' },
};

export interface BackupEnd {
  repositoryId: string;
  status: BackupStatus;
  previousStatus: BackupStatus | undefined;
  finishedAt: Date;
  durationMs: number;
}

const webUrl = (path: string) => new URL(path, new URL(apiEnv.OIDC_REDIRECT_URI).origin).toString();

const formatDuration = (durationMs: number) =>
  Duration.fromMillis(Math.max(1000, Math.round(durationMs / 1000) * 1000))
    .rescale()
    .toHuman({ unitDisplay: 'short' });

@Injectable()
export class BackupNotificationService {
  constructor(
    private readonly notifications: BackupNotificationRepository,
    private readonly connections: ConnectionRepository,
    private readonly suppressions: EmailSuppressionRepository,
    private readonly email: EmailRepository,
    private readonly logger: LoggerRepository,
  ) {}

  async getSettings(auth: AuthDto): Promise<BackupNotificationSettingsDto> {
    const [defaults, connections] = await Promise.all([
      this.notifications.getDefaults(auth.id),
      this.notifications.getConnectionOverrides(auth.id),
    ]);

    return {
      email: auth.email,
      emailEnabled: this.email.isEnabled(),
      defaults: defaults ?? DEFAULT_BACKUP_NOTIFICATIONS,
      connections: connections.map(({ id, name, type, onSuccess, onWarning, onFailure, frequency }) => ({
        connectionId: id,
        connectionName: name,
        connectionType: type,
        override:
          frequency === null
            ? null
            : { onSuccess: onSuccess!, onWarning: onWarning!, onFailure: onFailure!, frequency },
      })),
    };
  }

  async updateDefaults(auth: AuthDto, dto: BackupNotificationPreferencesDto): Promise<BackupNotificationSettingsDto> {
    await this.notifications.saveDefaults(auth.id, dto);
    return this.getSettings(auth);
  }

  async updateConnection(
    auth: AuthDto,
    connectionId: string,
    dto: BackupNotificationPreferencesDto,
  ): Promise<BackupNotificationSettingsDto> {
    await this.ensureConnectionOwned(auth, connectionId);
    await this.notifications.saveConnectionOverride(connectionId, dto);
    return this.getSettings(auth);
  }

  async resetConnection(auth: AuthDto, connectionId: string): Promise<BackupNotificationSettingsDto> {
    await this.ensureConnectionOwned(auth, connectionId);
    await this.notifications.deleteConnectionOverride(connectionId);
    return this.getSettings(auth);
  }

  async notifyBackupEnd(backup: BackupEnd): Promise<void> {
    try {
      await this.sendBackupEmail(backup);
    } catch (error) {
      this.logger.error(error, 'Failed to send backup notification email');
    }
  }

  private async sendBackupEmail({ repositoryId, status, previousStatus, finishedAt, durationMs }: BackupEnd) {
    const mapping = OUTCOMES[status];
    if (!mapping || !this.email.isEnabled()) {
      return;
    }

    const recipient = await this.notifications.getRecipient(repositoryId);
    if (!recipient || recipient.disabled) {
      return;
    }

    const preferences = {
      onSuccess: recipient.onSuccess ?? DEFAULT_BACKUP_NOTIFICATIONS.onSuccess,
      onWarning: recipient.onWarning ?? DEFAULT_BACKUP_NOTIFICATIONS.onWarning,
      onFailure: recipient.onFailure ?? DEFAULT_BACKUP_NOTIFICATIONS.onFailure,
      frequency: recipient.frequency ?? DEFAULT_BACKUP_NOTIFICATIONS.frequency,
    };
    if (!preferences[mapping.enabled]) {
      return;
    }
    if (preferences.frequency === BackupNotificationFrequency.StatusChange && previousStatus === status) {
      return;
    }

    const suppressed = await this.suppressions.reasons(recipient.email);
    if (suppressed.includes('bounced') || suppressed.includes('complained')) {
      return;
    }

    const rendered = await renderBackupStatusEmail({
      outcome: mapping.outcome,
      recovered:
        status === BackupStatus.Complete &&
        (previousStatus === BackupStatus.Failed || previousStatus === BackupStatus.Warn),
      repositoryName: recipient.repositoryName,
      connectionName: recipient.connectionName,
      finishedAt: DateTime.fromJSDate(finishedAt).toUTC().toFormat("d LLL yyyy, HH:mm 'UTC'"),
      duration: formatDuration(durationMs),
      dashboardUrl: webUrl('/dashboard/backups'),
      settingsUrl: webUrl('/dashboard/notifications'),
    });
    await this.email.send({ to: recipient.email, tag: `backup-${mapping.outcome}`, ...rendered });
  }

  private async ensureConnectionOwned(auth: AuthDto, connectionId: string) {
    const connection = await this.connections.getById(connectionId);
    if (connection?.userId !== auth.id) {
      throw new NotFoundException(`No connection with id ${connectionId}`);
    }
  }
}
