import { Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { inTransaction } from 'src/repositories/transaction.js';
import { WebhookRepository } from 'src/repositories/webhook.repository.js';
import { BackupStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { BackupSchedule } from 'src/schema/tables/repositorySchedule.table.js';

export interface ReportedSchedule {
  schedules: BackupSchedule[];
  paused: boolean;
  graceSeconds: number;
}

const toMilliseconds = (column: string) => sql<Date>`date_trunc('milliseconds', ${sql.ref(column)})`;

@Injectable()
export class RepositoryScheduleRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  withWebhooks<T>(operation: (schedules: RepositoryScheduleRepository, webhooks: WebhookRepository) => Promise<T>) {
    return inTransaction(this.db, (transaction) =>
      operation(new RepositoryScheduleRepository(transaction), new WebhookRepository(transaction)),
    );
  }

  async save(repositoryId: string, { schedules, paused, graceSeconds }: ReportedSchedule) {
    await this.db
      .insertInto('repositorySchedules')
      .values({ repositoryId, schedules, paused, graceSeconds })
      .onConflict((oc) =>
        oc
          .column('repositoryId')
          .doUpdateSet((eb) => ({
            schedules: eb.ref('excluded.schedules'),
            paused: eb.ref('excluded.paused'),
            graceSeconds: eb.ref('excluded.graceSeconds'),
            updatedAt: new Date(),
            overdueSince: null,
            overdueNotifiedAt: null,
          }))
          .where((eb) =>
            eb.or([
              eb('repositorySchedules.schedules', 'is distinct from', eb.ref('excluded.schedules')),
              eb('repositorySchedules.paused', 'is distinct from', eb.ref('excluded.paused')),
              eb('repositorySchedules.graceSeconds', 'is distinct from', eb.ref('excluded.graceSeconds')),
            ]),
          ),
      )
      .execute();
  }

  private selectScheduled() {
    return this.db
      .selectFrom('repositorySchedules')
      .innerJoin('repositories', 'repositories.id', 'repositorySchedules.repositoryId')
      .innerJoin('connections', 'connections.id', 'repositories.connectionId')
      .innerJoin('users', 'users.id', 'repositories.userId')
      .leftJoin('repositoryMetrics', 'repositoryMetrics.id', 'repositories.id')
      .leftJoin('connectionBackupNotificationPreferences as overrides', 'overrides.connectionId', 'connections.id')
      .leftJoin('backupNotificationPreferences as defaults', 'defaults.userId', 'users.id')
      .select([
        'repositorySchedules.repositoryId',
        'repositorySchedules.schedules',
        'repositorySchedules.graceSeconds',
        'repositorySchedules.updatedAt as scheduleUpdatedAt',
        'repositorySchedules.overdueSince',
        'repositories.name as repositoryName',
        'connections.id as connectionId',
        'connections.name as connectionName',
        'users.email',
        'repositoryMetrics.lastSuccessfulBackup',
        'repositoryMetrics.lastStarted',
        'repositoryMetrics.lastBackup',
        'repositoryMetrics.lastBackupStatus',
      ])
      .select((eb) => [
        eb.fn.coalesce('overrides.onOverdue', 'defaults.onOverdue').as('onOverdue'),
        eb.fn.coalesce('overrides.overdueGraceHours', 'defaults.overdueGraceHours').as('overdueGraceHours'),
      ])
      .where('users.disabled', '=', false)
      .orderBy('connections.id')
      .orderBy('repositories.name');
  }

  getOverdueCandidates() {
    return this.selectScheduled()
      .where('repositorySchedules.paused', '=', false)
      .where('repositorySchedules.overdueSince', 'is', null)
      .where(sql<number>`jsonb_array_length(${sql.ref('repositorySchedules.schedules')})`, '>', 0)
      .execute();
  }

  getUnannouncedOverdue() {
    return this.selectScheduled()
      .where('repositorySchedules.overdueSince', 'is not', null)
      .where('repositorySchedules.overdueNotifiedAt', 'is', null)
      .execute();
  }

  async countAttemptsSince(repositoryId: string, since: Date) {
    const rows = await this.db
      .selectFrom('repositoryMetricsHistory')
      .select('backupStatus')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('repositoryId', '=', repositoryId)
      .where('createdAt', '>', since)
      .where('backupStatus', 'in', [BackupStatus.Failed, BackupStatus.Skipped])
      .groupBy('backupStatus')
      .execute();
    const count = (status: BackupStatus) => Number(rows.find((row) => row.backupStatus === status)?.count ?? 0);
    return { failed: count(BackupStatus.Failed), skipped: count(BackupStatus.Skipped) };
  }

  async markOverdue(repositoryId: string, since: Date, reference: Date) {
    const row = await this.db
      .updateTable('repositorySchedules')
      .set({ overdueSince: since })
      .where('repositoryId', '=', repositoryId)
      .where('overdueSince', 'is', null)
      .where('paused', '=', false)
      .where(toMilliseconds('repositorySchedules.updatedAt'), '<=', reference)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('repositoryMetrics')
              .select('repositoryMetrics.id')
              .where('repositoryMetrics.id', '=', repositoryId)
              .where(toMilliseconds('repositoryMetrics.lastSuccessfulBackup'), '>', reference),
          ),
        ),
      )
      .returning('repositoryId')
      .executeTakeFirst();
    return row !== undefined;
  }

  async markAnnounced(repositoryIds: string[]) {
    await this.db
      .updateTable('repositorySchedules')
      .set({ overdueNotifiedAt: new Date() })
      .where('repositoryId', 'in', repositoryIds)
      .where('overdueSince', 'is not', null)
      .where('overdueNotifiedAt', 'is', null)
      .execute();
  }

  clearOverdue(repositoryId: string) {
    return this.db
      .updateTable('repositorySchedules')
      .from(
        this.db
          .selectFrom('repositorySchedules')
          .select(['repositoryId', 'overdueSince', 'overdueNotifiedAt'])
          .where('repositoryId', '=', repositoryId)
          .as('previous'),
      )
      .set({ overdueSince: null, overdueNotifiedAt: null })
      .whereRef('repositorySchedules.repositoryId', '=', 'previous.repositoryId')
      .where('repositorySchedules.overdueSince', 'is not', null)
      .returning(['previous.overdueSince', 'previous.overdueNotifiedAt'])
      .executeTakeFirst();
  }
}
