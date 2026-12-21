import { type OverdueCause as EmailOverdueCause, renderBackupOverdueEmail } from '@common/emails';
import { EmailRepository } from '@common/server/email';
import { LoggerRepository } from '@common/server/otel';
import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createHash } from 'node:crypto';
import { DEFAULT_BACKUP_NOTIFICATIONS } from 'src/constants.js';
import { DatabaseLock, WebhookEventType } from 'src/enum.js';
import { env } from 'src/env.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { RepositoryScheduleRepository } from 'src/repositories/repositorySchedule.repository.js';
import { WebhookService } from 'src/services/webhook.service.js';
import {
  OverdueCause,
  overdueCause,
  overdueReference,
  overdueSince,
  ScheduledRepository,
} from 'src/utils/backupSchedule.js';
import { formatEmailTimestamp } from 'src/utils/email.js';

type Candidate = Awaited<ReturnType<RepositoryScheduleRepository['getUnannouncedOverdue']>>[number];

const webUrl = (path: string) => new URL(path, env.WEB_BASE_URL).href;

const toScheduled = (candidate: Candidate): ScheduledRepository => ({
  schedules: candidate.schedules,
  graceSeconds: candidate.graceSeconds,
  overdueGraceHours: candidate.overdueGraceHours ?? DEFAULT_BACKUP_NOTIFICATIONS.overdueGraceHours,
  scheduleUpdatedAt: candidate.scheduleUpdatedAt,
  lastSuccessfulBackup: candidate.lastSuccessfulBackup ?? null,
  lastStarted: candidate.lastStarted ?? null,
  lastBackup: candidate.lastBackup ?? null,
  lastBackupStatus: candidate.lastBackupStatus ?? null,
});

const toEmailCause = (cause: OverdueCause): EmailOverdueCause => {
  switch (cause.kind) {
    case 'silent': {
      return { kind: 'silent', lastSeen: cause.lastSeen && formatEmailTimestamp(cause.lastSeen) };
    }
    case 'running': {
      return { kind: 'running', startedAt: formatEmailTimestamp(cause.startedAt) };
    }
    default: {
      return cause;
    }
  }
};

const announcementKey = (repositories: Candidate[]) => {
  const episodes = repositories.map(
    ({ repositoryId, overdueSince }) => `${repositoryId}@${overdueSince?.toISOString()}`,
  );
  return `backup-overdue/${createHash('sha256').update(episodes.toSorted().join(',')).digest('hex')}`;
};

const byConnection = (candidates: Candidate[]) => {
  const groups = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    groups.set(candidate.connectionId, [...(groups.get(candidate.connectionId) ?? []), candidate]);
  }
  return [...groups.values()];
};

@Injectable()
export class BackupOverdueService {
  constructor(
    private readonly schedules: RepositoryScheduleRepository,
    private readonly suppressions: EmailSuppressionRepository,
    private readonly database: DatabaseRepository,
    private readonly email: EmailRepository,
    private readonly webhooks: WebhookService,
    private readonly logger: LoggerRepository,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async checkSchedules() {
    await this.database.tryWithLock(DatabaseLock.BackupOverdue, () => this.markOverdue(new Date()));
  }

  async markOverdue(now: Date) {
    for (const candidate of await this.schedules.getOverdueCandidates()) {
      const repository = toScheduled(candidate);
      const since = overdueSince(repository, now);
      if (!since) {
        continue;
      }
      try {
        await this.startEpisode(candidate, repository, since);
      } catch (error) {
        this.logger.error(error, `Failed to mark repository ${candidate.repositoryId} overdue`);
      }
    }

    if (!this.email.isEnabled()) {
      return;
    }

    for (const repositories of byConnection(await this.schedules.getUnannouncedOverdue())) {
      try {
        if (await this.sendOverdueEmail(repositories)) {
          await this.schedules.markAnnounced(repositories.map(({ repositoryId }) => repositoryId));
        }
      } catch (error) {
        this.logger.error(error, 'Failed to send missed backup email');
      }
    }
  }

  private async startEpisode(candidate: Candidate, repository: ScheduledRepository, since: Date) {
    const reference = overdueReference(repository);
    const attempts = await this.schedules.countAttemptsSince(candidate.repositoryId, reference);
    await this.schedules.withWebhooks(async (schedules, webhooks) => {
      if (!(await schedules.markOverdue(candidate.repositoryId, since, reference))) {
        return;
      }
      await this.webhooks.queueRepositoryEvent(
        candidate.repositoryId,
        WebhookEventType.BackupOverdue,
        since,
        {
          overdueSince: since,
          lastSuccessfulBackup: repository.lastSuccessfulBackup,
          cause: overdueCause(repository, attempts),
        },
        webhooks,
      );
    });
  }

  private async sendOverdueEmail(repositories: Candidate[]): Promise<boolean> {
    const [{ email, connectionName, onOverdue }] = repositories as [Candidate, ...Candidate[]];
    if (!(onOverdue ?? DEFAULT_BACKUP_NOTIFICATIONS.onOverdue)) {
      return false;
    }

    const suppressed = await this.suppressions.reasons(email);
    if (suppressed.includes('bounced') || suppressed.includes('complained')) {
      return false;
    }

    const rendered = await renderBackupOverdueEmail({
      connectionName,
      repositories: await Promise.all(
        repositories.map(async (candidate) => {
          const repository = toScheduled(candidate);
          const attempts = await this.schedules.countAttemptsSince(
            candidate.repositoryId,
            overdueReference(repository),
          );
          return {
            name: candidate.repositoryName,
            lastSuccessfulBackup:
              repository.lastSuccessfulBackup && formatEmailTimestamp(repository.lastSuccessfulBackup),
            cause: toEmailCause(overdueCause(repository, attempts)),
          };
        }),
      ),
      dashboardUrl: webUrl('/dashboard/connections'),
      settingsUrl: webUrl('/dashboard/notifications'),
    });
    await this.email.send(
      { to: email, tag: 'backup-overdue', ...rendered },
      { idempotencyKey: announcementKey(repositories) },
    );
    return true;
  }
}
