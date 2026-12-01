import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, sql, Updateable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from 'src/schema/index.js';
import { UserTable } from 'src/schema/tables/user.table.js';
import { toCursorPage } from 'src/utils/pagination.js';

export type UserSortField = 'createdAt' | 'email';

export interface UserListOptions {
  cursor?: string;
  limit: number;
  q?: string;
  sort: UserSortField;
  order: 'asc' | 'desc';
}

@Injectable()
export class UserRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  async list({ cursor, limit, q, sort, order }: UserListOptions) {
    const pattern = `%${q?.replaceAll(/[%_\\]/g, String.raw`\$&`)}%`;
    const rows = await this.db
      .selectFrom('users')
      .selectAll()
      .orderBy(sort, order)
      .orderBy('id', order)
      .limit(limit + 1)
      .$if(cursor !== undefined, (qb) =>
        qb.where(
          sql<boolean>`(${sql.ref(`users.${sort}`)}, "users"."id") ${sql.raw(order === 'asc' ? '>' : '<')} (select ${sql.ref(sort)}, "id" from "users" where "id" = ${cursor!})`,
        ),
      )
      .$if(q !== undefined, (qb) =>
        qb.where((eb) => eb.or([eb('email', 'ilike', pattern), eb('name', 'ilike', pattern), eb('sub', '=', q!)])),
      )
      .execute();

    return toCursorPage(rows, limit);
  }

  stats(since: { week: Date; month: Date }) {
    return this.db
      .selectFrom('users')
      .select((eb) => [
        eb.fn.countAll<string>().as('total'),
        eb.fn.countAll<string>().filterWhere('disabled', '=', true).as('disabled'),
        eb.fn.countAll<string>().filterWhere('createdAt', '>=', since.week).as('createdLastWeek'),
        eb.fn.countAll<string>().filterWhere('createdAt', '>=', since.month).as('createdLastMonth'),
      ])
      .executeTakeFirstOrThrow();
  }

  get(id: string) {
    return this.db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  }

  getBySub(sub: string) {
    return this.db.selectFrom('users').selectAll().where('sub', '=', sub).executeTakeFirst();
  }

  create(user: Insertable<UserTable>) {
    return this.db.insertInto('users').values(user).returningAll().executeTakeFirstOrThrow();
  }

  update(id: string, user: Updateable<UserTable>) {
    return this.db.updateTable('users').where('id', '=', id).set(user).execute();
  }

  delete(id: string) {
    return this.db.deleteFrom('users').where('id', '=', id).execute();
  }

  async hasRepositories(userId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('repositories')
      .where('userId', '=', userId)
      .select('id')
      .limit(1)
      .executeTakeFirst();

    return row !== undefined;
  }
}
