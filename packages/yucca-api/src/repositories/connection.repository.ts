import { Injectable } from '@nestjs/common';
import { Insertable, Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from 'src/schema/index.js';
import { ConnectionTable } from 'src/schema/tables/connection.table.js';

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

  getByUserTypeClientName(userId: string, type: string, clientName: string) {
    return this.db
      .selectFrom('connections')
      .selectAll()
      .where('userId', '=', userId)
      .where('type', '=', type)
      .where('clientName', '=', clientName)
      .executeTakeFirst();
  }

  async getOrCreateDefault(userId: string) {
    const existing = await this.db
      .selectFrom('connections')
      .selectAll()
      .where('userId', '=', userId)
      .where('type', '=', 'immich')
      .orderBy('createdAt', 'asc')
      .orderBy('id', 'asc')
      .executeTakeFirst();

    return existing ?? (await this.create({ userId, type: 'immich', name: 'Immich' }));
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
}
