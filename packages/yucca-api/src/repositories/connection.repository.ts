import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, Selectable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from 'src/schema/index.js';
import { AuditLogTable } from 'src/schema/tables/auditLog.table.js';
import { ConnectionTable } from 'src/schema/tables/connection.table.js';
import { RepositoryTable } from 'src/schema/tables/repository.table.js';

@Injectable()
export class ConnectionRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  create(connection: Omit<Insertable<ConnectionTable>, 'clientName'>) {
    return this.db
      .insertInto('connections')
      .values({ ...connection, clientName: connection.name })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  getById(id: string) {
    return this.db.selectFrom('connections').selectAll().where('id', '=', id).executeTakeFirst();
  }

  getByUser(userId: string) {
    return this.db
      .selectFrom('connections')
      .selectAll()
      .where('userId', '=', userId)
      .orderBy('createdAt', 'asc')
      .orderBy('id', 'asc')
      .execute();
  }

  getByUserWithRepositoryCounts(userId: string) {
    return this.db
      .selectFrom('connections')
      .leftJoin('connectionMetrics', 'connectionMetrics.connectionId', 'connections.id')
      .select([
        'connections.id',
        'connections.type',
        'connections.name',
        'connections.createdAt',
        'connections.lastSeenAt',
      ])
      .select(['connectionMetrics.sizeBytes', 'connectionMetrics.objectCount', 'connectionMetrics.billableBytes'])
      .select((eb) =>
        eb
          .selectFrom('repositories')
          .select((inner) => inner.fn.countAll<number>().as('count'))
          .whereRef('repositories.connectionId', '=', 'connections.id')
          .as('repositoryCount'),
      )
      .select((eb) =>
        eb
          .selectFrom('sessions')
          .select((inner) => inner.fn.countAll<number>().as('count'))
          .whereRef('sessions.connectionId', '=', 'connections.id')
          .as('sessionCount'),
      )
      .where('userId', '=', userId)
      .orderBy('createdAt', 'asc')
      .orderBy('id', 'asc')
      .execute();
  }

  getDefault(userId: string) {
    return this.db
      .selectFrom('connections')
      .selectAll()
      .where('userId', '=', userId)
      .where('type', '=', 'immich')
      .orderBy('createdAt', 'asc')
      .orderBy('id', 'asc')
      .executeTakeFirst();
  }

  async getOrCreateDefault(userId: string) {
    const existing = await this.getDefault(userId);
    return existing ?? (await this.create({ userId, type: 'immich', name: 'Immich' }));
  }

  getInstanceConnections(
    userId: string,
    type: string,
    instance: { clientName: string; connectionId?: string; repositoryIds: string[] },
  ) {
    const { clientName, connectionId, repositoryIds } = instance;
    return this.db
      .selectFrom('connections')
      .selectAll('connections')
      .select((eb) =>
        eb
          .selectFrom('repositories')
          .select((inner) => inner.fn.countAll<number>().as('count'))
          .whereRef('repositories.connectionId', '=', 'connections.id')
          .as('repositoryCount'),
      )
      .select((eb) =>
        repositoryIds.length > 0
          ? eb
              .selectFrom('repositories')
              .select((inner) => inner.fn.countAll<number>().as('count'))
              .whereRef('repositories.connectionId', '=', 'connections.id')
              .where('repositories.id', 'in', repositoryIds)
              .as('instanceRepositoryCount')
          : eb.lit(0).as('instanceRepositoryCount'),
      )
      .where('connections.userId', '=', userId)
      .where('connections.type', '=', type)
      .where((eb) =>
        eb.or([
          eb('connections.clientName', '=', clientName),
          ...(connectionId ? [eb('connections.id', '=', connectionId)] : []),
          ...(repositoryIds.length > 0
            ? [
                eb.exists(
                  eb
                    .selectFrom('repositories')
                    .select('repositories.id')
                    .whereRef('repositories.connectionId', '=', 'connections.id')
                    .where('repositories.id', 'in', repositoryIds),
                ),
              ]
            : []),
        ]),
      )
      .orderBy('connections.createdAt', 'asc')
      .orderBy('connections.id', 'asc')
      .execute();
  }

  async mergeInto(targetId: string, sourceIds: string[], repositoryIds: string[]): Promise<string[]> {
    if (sourceIds.length === 0) {
      return [];
    }

    return this.db.transaction().execute(async (trx) => {
      await trx
        .selectFrom('connections')
        .select('id')
        .where('id', 'in', [targetId, ...sourceIds])
        .forUpdate()
        .execute();

      if (repositoryIds.length > 0) {
        await trx
          .updateTable('repositories')
          .set({ connectionId: targetId })
          .where('id', 'in', repositoryIds)
          .where('connectionId', 'in', sourceIds)
          .execute();
      }

      const emptied = await trx
        .selectFrom('connections')
        .select('id')
        .where('id', 'in', sourceIds)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('repositories')
                .select('repositories.id')
                .whereRef('repositories.connectionId', '=', 'connections.id'),
            ),
          ),
        )
        .execute();
      const emptiedIds = emptied.map(({ id }) => id);
      if (emptiedIds.length === 0) {
        return [];
      }

      await trx
        .updateTable('sessions')
        .set({ connectionId: targetId })
        .where('connectionId', 'in', emptiedIds)
        .execute();
      await trx
        .insertInto('connectionBackupNotificationPreferences')
        .columns(['connectionId', 'onSuccess', 'onWarning', 'onFailure', 'frequency', 'updatedAt'])
        .expression((eb) =>
          eb
            .selectFrom('connectionBackupNotificationPreferences as preferences')
            .innerJoin('connections', 'connections.id', 'preferences.connectionId')
            .select([
              eb.val(targetId).as('connectionId'),
              'preferences.onSuccess',
              'preferences.onWarning',
              'preferences.onFailure',
              'preferences.frequency',
              'preferences.updatedAt',
            ])
            .where('preferences.connectionId', 'in', emptiedIds)
            .orderBy('preferences.updatedAt', 'desc')
            .orderBy('connections.createdAt', 'asc')
            .limit(1),
        )
        .onConflict((oc) => oc.column('connectionId').doNothing())
        .execute();
      await trx.deleteFrom('connections').where('id', 'in', emptiedIds).execute();
      return emptiedIds;
    });
  }

  async setClientName(id: string, clientName: string) {
    await this.db.updateTable('connections').set({ clientName }).where('id', '=', id).execute();
  }

  async touchLastSeen(id: string) {
    await this.db.updateTable('connections').set({ lastSeenAt: new Date() }).where('id', '=', id).execute();
  }

  update(id: string, connection: Partial<Pick<ConnectionTable, 'name'>>) {
    return this.db
      .updateTable('connections')
      .set(connection)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  async delete(id: string) {
    await this.db.deleteFrom('connections').where('id', '=', id).execute();
  }

  async hasWriteOnceRepositories(id: string) {
    const row = await this.db
      .selectFrom('repositories')
      .select('id')
      .where('connectionId', '=', id)
      .where('worm', '=', true)
      .executeTakeFirst();
    return row !== undefined;
  }

  async deleteWithRepositories(
    id: string,
    audit: (repositories: Selectable<RepositoryTable>[]) => Insertable<AuditLogTable>[],
  ) {
    await this.db.transaction().execute(async (trx) => {
      await trx.selectFrom('connections').select('id').where('id', '=', id).forUpdate().execute();
      const repositories = await trx
        .selectFrom('repositories')
        .selectAll()
        .where('connectionId', '=', id)
        .forUpdate()
        .execute();
      const entries = audit(repositories);
      if (entries.length > 0) {
        await trx.insertInto('auditLog').values(entries).execute();
      }
      await trx.deleteFrom('repositories').where('connectionId', '=', id).execute();
      await trx.deleteFrom('connections').where('id', '=', id).execute();
    });
  }
}
