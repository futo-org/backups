import { type OverdueCause as EmailOverdueCause, renderBackupOverdueEmail } from '@common/emails';
import { EmailRepository } from '@common/server/email';
import { LoggerRepository } from '@common/server/otel';
import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DEFAULT_BACKUP_NOTIFICATIONS } from 'src/constants.js';
import { DatabaseLock } from 'src/enum.js';
import { env } from 'src/env.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { RepositoryScheduleRepository } from 'src/repositories/repositorySchedule.repository.js';
import {
  OverdueCause,
  overdueCause,
  overdueReference,
  overdueSince,
  ScheduledRepository,
} from 'src/utils/backupSchedule.js';
import { formatEmailTimestamp } from 'src/utils/email.js';

type Candidate = Awaited<ReturnType<RepositoryScheduleRepository['getOverdueCandidates']>>[number];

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
    private readonly logger: LoggerRepository,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async checkSchedules() {
    await this.database.tryWithLock(DatabaseLock.BackupOverdue, () => this.markOverdue(new Date()));
  }

  async markOverdue(now: Date) {
    const overdue: Candidate[] = [];
    for (const candidate of await this.schedules.getOverdueCandidates()) {
      const since = overdueSince(toScheduled(candidate), now);
      if (since && (await this.schedules.markOverdue(candidate.repositoryId, since))) {
        overdue.push(candidate);
      }
    }

    for (const repositories of byConnection(overdue)) {
      try {
        await this.sendOverdueEmail(repositories);
      } catch (error) {
        this.logger.error(error, 'Failed to send missed backup email');
      }
    }
  }

  private async sendOverdueEmail(repositories: Candidate[]) {
    const [{ email, connectionName, onOverdue }] = repositories as [Candidate, ...Candidate[]];
    if (!this.email.isEnabled() || !(onOverdue ?? DEFAULT_BACKUP_NOTIFICATIONS.onOverdue)) {
      return;
    }

    const suppressed = await this.suppressions.reasons(email);
    if (suppressed.includes('bounced') || suppressed.includes('complained')) {
      return;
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
    await this.email.send({ to: email, tag: 'backup-overdue', ...rendered });
  }
}
