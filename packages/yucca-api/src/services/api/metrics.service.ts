import { LoggerRepository, MetricService } from '@common/server/otel';
import { Injectable } from '@nestjs/common';
import { Counter, Gauge } from '@opentelemetry/api';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import {
  SubmitBackupEndRequestDto,
  SubmitStructuredLogRequestDto,
  SubmitUpdateSizeRequestDto,
} from 'src/dto/api/metrics.dto.js';
import { CursorPaginationDto } from 'src/dto/api/pagination.dto.js';
import { WebhookEventType } from 'src/enum.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { RepositoryMetricsRepository } from 'src/repositories/repositoryMetrics.repository.js';
import { RepositoryMetricsHistoryRepository } from 'src/repositories/repositoryMetricsHistory.repository.js';
import { RepositoryScheduleRepository } from 'src/repositories/repositorySchedule.repository.js';
import { BackupStatus } from 'src/schema/enum.js';
import { BackupNotificationService } from 'src/services/api/backupNotification.service.js';
import { WebhookService } from 'src/services/webhook.service.js';
import { SUCCESSFUL_BACKUP_STATUSES } from 'src/utils/backupSchedule.js';
import { resolveLimit } from 'src/utils/pagination.js';
import { ensureOwned } from 'src/utils/repository.js';

const toUnixSeconds = (date: Date) => Math.floor(date.getTime() / 1000);

const BACKUP_END_EVENTS: Partial<Record<BackupStatus, WebhookEventType>> = {
  [BackupStatus.Complete]: WebhookEventType.BackupSucceeded,
  [BackupStatus.Warn]: WebhookEventType.BackupWarning,
  [BackupStatus.Failed]: WebhookEventType.BackupFailed,
};

@Injectable()
export class MetricsService {
  private readonly userRepositorySize: Gauge;
  private readonly userLastStarted: Gauge;
  private readonly userBackupSkipped: Counter;
  private readonly userLastBackup: Gauge;
  private readonly userLastSuccessfulBackup: Gauge;
  private readonly userLastBackupDuration: Gauge;

  constructor(
    private readonly logger: LoggerRepository,
    private readonly repositories: RepositoryRepository,
    private readonly metrics: RepositoryMetricsRepository,
    private readonly history: RepositoryMetricsHistoryRepository,
    private readonly schedules: RepositoryScheduleRepository,
    private readonly notifications: BackupNotificationService,
    private readonly webhooks: WebhookService,
    metricService: MetricService,
  ) {
    this.userRepositorySize = metricService.getGauge('user_repository_size', {
      description: 'Repository size in bytes',
    });
    this.userLastStarted = metricService.getGauge('user_last_started', {
      description: 'Unix timestamp of the last backup start',
    });
    this.userBackupSkipped = metricService.getCounter('user_backup_skipped', {
      description: 'Scheduled backups skipped because one was already queued or running',
    });
    this.userLastBackup = metricService.getGauge('user_last_backup', {
      description: 'Unix timestamp of the last backup attempt',
    });
    this.userLastSuccessfulBackup = metricService.getGauge('user_last_successful_backup', {
      description: 'Unix timestamp of the last successful backup',
    });
    this.userLastBackupDuration = metricService.getGauge('user_last_backup_duration', {
      description: 'Duration of the last backup in milliseconds',
    });
  }

  async submitBackupStart(auth: AuthDto, repositoryId: string) {
    ensureOwned(await this.repositories.find(repositoryId), auth.id, repositoryId);

    const now = new Date();
    await this.metrics.save(repositoryId, {
      lastStarted: now,
      lastBackupStatus: BackupStatus.Incomplete,
    });

    await this.history.create({
      repositoryId,
      started: now,
      backupStatus: BackupStatus.Incomplete,
    });

    this.userLastStarted.record(toUnixSeconds(now), { user_id: auth.id, repository_id: repositoryId });

    await this.webhooks.publishRepositoryEvent(repositoryId, WebhookEventType.BackupStarted, now, { startedAt: now });
  }

  async submitBackupEnd(auth: AuthDto, repositoryId: string, { durationMs, status }: SubmitBackupEndRequestDto) {
    ensureOwned(await this.repositories.find(repositoryId), auth.id, repositoryId);

    if (status === BackupStatus.Skipped) {
      await this.history.create({ repositoryId, backupStatus: status });
      this.userBackupSkipped.add(1, { user_id: auth.id, repository_id: repositoryId });
      return;
    }

    const now = new Date();
    const succeeded = SUCCESSFUL_BACKUP_STATUSES.has(status);
    await this.metrics.save(repositoryId, {
      lastBackup: now,
      lastBackupDuration: durationMs,
      lastBackupStatus: status,
      ...(succeeded && { lastSuccessfulBackup: now }),
    });
    const clearedOverdue = succeeded ? await this.schedules.clearOverdue(repositoryId) : undefined;

    const previousStatus = await this.history.recordOutcome({
      repositoryId,
      backup: now,
      backupStatus: status,
      backupDuration: durationMs,
    });

    this.userLastBackup.record(toUnixSeconds(now), { user_id: auth.id, repository_id: repositoryId });
    this.userLastBackupDuration.record(durationMs, { user_id: auth.id, repository_id: repositoryId });

    if (status === BackupStatus.Complete) {
      this.userLastSuccessfulBackup.record(toUnixSeconds(now), { user_id: auth.id, repository_id: repositoryId });
    }

    // Not awaited: Resend sends are rate limited per process, and the client should not wait on them.
    void this.notifications.notifyBackupEnd({
      repositoryId,
      status,
      previousStatus,
      missedBackupAnnounced: Boolean(clearedOverdue?.overdueNotifiedAt),
      finishedAt: now,
      durationMs,
    });

    const endEvent = BACKUP_END_EVENTS[status];
    if (endEvent) {
      await this.webhooks.publishRepositoryEvent(repositoryId, endEvent, now, {
        status,
        previousStatus: previousStatus ?? null,
        finishedAt: now,
        durationMs,
      });
    }
    if (clearedOverdue?.overdueSince) {
      await this.webhooks.publishRepositoryEvent(repositoryId, WebhookEventType.BackupRecovered, now, {
        overdueSince: clearedOverdue.overdueSince,
        recoveredAt: now,
      });
    }
  }

  async submitRepositorySize(auth: AuthDto, repositoryId: string, dto: SubmitUpdateSizeRequestDto) {
    ensureOwned(await this.repositories.find(repositoryId), auth.id, repositoryId);

    await this.metrics.save(repositoryId, { sizeBytes: dto.sizeBytes });
    await this.history.create({ repositoryId, sizeBytes: dto.sizeBytes });

    this.userRepositorySize.record(dto.sizeBytes, { user_id: auth.id, repository_id: repositoryId });
  }

  submitStructuredLog(auth: AuthDto, dto: SubmitStructuredLogRequestDto) {
    this.logger.info({
      _msg: `[telemetry] ${dto.summary}`,
      customerId: auth.id,
      data: dto.data,
    });
  }

  async listHistory(auth: AuthDto, repositoryId: string, query: CursorPaginationDto) {
    ensureOwned(await this.repositories.find(repositoryId), auth.id, repositoryId);

    return this.history.list({
      repositoryId,
      cursor: query.cursor,
      limit: resolveLimit(query.limit),
    });
  }
}
