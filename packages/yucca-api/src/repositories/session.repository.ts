import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, Updateable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from 'src/schema/index.js';
import { SessionTable } from 'src/schema/tables/session.table.js';

@Injectable()
export class SessionRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  create(session: Insertable<SessionTable>) {
    return this.db.insertInto('sessions').values(session).returningAll().executeTakeFirstOrThrow();
  }

  getByUser(userId: string) {
    return this.db.selectFrom('sessions').select(['id', 'userId']).where('userId', '=', userId).execute();
  }

  getActivityByUser(userId: string) {
    return this.db
      .selectFrom('sessions')
      .leftJoin('connections', 'connections.id', 'sessions.connectionId')
      .select([
        'sessions.id',
        'sessions.kind',
        'sessions.createdAt',
        'sessions.lastSeenAt',
        'sessions.lastSeenIp',
        'sessions.userAgent',
        'sessions.connectionId',
        'connections.name as connectionName',
        'connections.type as connectionType',
      ])
      .where('sessions.userId', '=', userId)
      .orderBy('sessions.lastSeenAt', (ob) => ob.desc().nullsLast())
      .orderBy('sessions.createdAt', (ob) => ob.desc().nullsLast())
      .orderBy('sessions.id')
      .execute();
  }

  touch(id: string, activity: Pick<Updateable<SessionTable>, 'lastSeenIp' | 'userAgent'>) {
    return this.db
      .updateTable('sessions')
      .set({ ...activity, lastSeenAt: new Date() })
      .where('id', '=', id)
      .execute();
  }

  delete(id: string) {
    return this.db.deleteFrom('sessions').where('id', '=', id).execute();
  }

  async deleteOwned(userId: string, id: string) {
    const { numDeletedRows } = await this.db
      .deleteFrom('sessions')
      .where('id', '=', id)
      .where('userId', '=', userId)
      .executeTakeFirst();
    return numDeletedRows > 0n;
  }

  async deleteOtherWebSessions(userId: string, keepId: string) {
    const { numDeletedRows } = await this.db
      .deleteFrom('sessions')
      .where('userId', '=', userId)
      .where('kind', '=', 'web')
      .where('id', '!=', keepId)
      .executeTakeFirst();
    return Number(numDeletedRows);
  }

  deleteByUser(userId: string) {
    return this.db.deleteFrom('sessions').where('userId', '=', userId).execute();
  }
}
