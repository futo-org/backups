import { Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { BackupNotificationFrequency } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';

export interface BackupNotificationPreferences {
  onSuccess: boolean;
  onWarning: boolean;
  onFailure: boolean;
  frequency: BackupNotificationFrequency;
  onOverdue: boolean;
  overdueGraceHours: number;
}

export type BackupNotificationPreferencesUpdate = Omit<
  BackupNotificationPreferences,
  'onOverdue' | 'overdueGraceHours'
> &
  Partial<Pick<BackupNotificationPreferences, 'onOverdue' | 'overdueGraceHours'>>;

const preferenceColumns = [
  'onSuccess',
  'onWarning',
  'onFailure',
  'frequency',
  'onOverdue',
  'overdueGraceHours',
] as const;

@Injectable()
export class BackupNotificationRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  getDefaults(userId: string): Promise<BackupNotificationPreferences | undefined> {
    return this.db
      .selectFrom('backupNotificationPreferences')
      .select(preferenceColumns)
      .where('userId', '=', userId)
      .executeTakeFirst();
  }

  async saveDefaults(userId: string, preferences: BackupNotificationPreferencesUpdate) {
    await this.db
      .insertInto('backupNotificationPreferences')
      .values({ userId, ...preferences })
      .onConflict((oc) => oc.column('userId').doUpdateSet({ ...preferences, updatedAt: new Date() }))
      .execute();
  }

  getConnectionOverrides(userId: string) {
    return this.db
      .selectFrom('connections')
      .leftJoin('connectionBackupNotificationPreferences as overrides', 'overrides.connectionId', 'connections.id')
      .select(['connections.id', 'connections.name', 'connections.type'])
      .select([
        'overrides.onSuccess',
        'overrides.onWarning',
        'overrides.onFailure',
        'overrides.frequency',
        'overrides.onOverdue',
        'overrides.overdueGraceHours',
      ])
      .select((eb) =>
        eb
          .exists(
            eb
              .selectFrom('repositories')
              .innerJoin('repositorySchedules', 'repositorySchedules.repositoryId', 'repositories.id')
              .whereRef('repositories.connectionId', '=', 'connections.id'),
          )
          .$castTo<boolean>()
          .as('reportsSchedule'),
      )
      .where('connections.userId', '=', userId)
      .orderBy('connections.createdAt', 'asc')
      .orderBy('connections.id', 'asc')
      .execute();
  }

  async saveConnectionOverride(connectionId: string, preferences: BackupNotificationPreferencesUpdate) {
    await this.db
      .insertInto('connectionBackupNotificationPreferences')
      .values({ connectionId, ...preferences })
      .onConflict((oc) => oc.column('connectionId').doUpdateSet({ ...preferences, updatedAt: new Date() }))
      .execute();
  }

  async deleteConnectionOverride(connectionId: string) {
    await this.db
      .deleteFrom('connectionBackupNotificationPreferences')
      .where('connectionId', '=', connectionId)
      .execute();
  }

  getRecipient(repositoryId: string) {
    return this.db
      .selectFrom('repositories')
      .innerJoin('connections', 'connections.id', 'repositories.connectionId')
      .innerJoin('users', 'users.id', 'repositories.userId')
      .leftJoin('connectionBackupNotificationPreferences as overrides', 'overrides.connectionId', 'connections.id')
      .leftJoin('backupNotificationPreferences as defaults', 'defaults.userId', 'users.id')
      .select([
        'repositories.name as repositoryName',
        'connections.name as connectionName',
        'users.email',
        'users.disabled',
      ])
      .select((eb) => [
        eb.fn.coalesce('overrides.onSuccess', 'defaults.onSuccess').as('onSuccess'),
        eb.fn.coalesce('overrides.onWarning', 'defaults.onWarning').as('onWarning'),
        eb.fn.coalesce('overrides.onFailure', 'defaults.onFailure').as('onFailure'),
        eb.fn.coalesce('overrides.frequency', 'defaults.frequency').as('frequency'),
        eb.fn.coalesce('overrides.onOverdue', 'defaults.onOverdue').as('onOverdue'),
      ])
      .where('repositories.id', '=', repositoryId)
      .executeTakeFirst();
  }
}
