import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, sql, Updateable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from 'src/schema/index.js';
import { AnnouncementTable } from 'src/schema/tables/announcement.table.js';

export interface AnnouncementAudience {
  app: string;
  userId: string | null;
  enabledFlags: string[];
}

@Injectable()
export class AnnouncementRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  list() {
    return this.db.selectFrom('announcements').selectAll().orderBy('createdAt', 'desc').execute();
  }

  get(id: string) {
    return this.db
      .selectFrom('announcements')
      .selectAll()
      .where('id', '=', sql<string>`${id}::uuid`)
      .executeTakeFirst();
  }

  create(announcement: Insertable<AnnouncementTable>) {
    return this.db.insertInto('announcements').values(announcement).returningAll().executeTakeFirstOrThrow();
  }

  update(id: string, announcement: Updateable<AnnouncementTable>) {
    return this.db
      .updateTable('announcements')
      .set({ ...announcement, updatedAt: new Date() })
      .where('id', '=', sql<string>`${id}::uuid`)
      .returningAll()
      .executeTakeFirst();
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.db
      .deleteFrom('announcements')
      .where('id', '=', sql<string>`${id}::uuid`)
      .executeTakeFirst();
    return result.numDeletedRows > 0n;
  }

  listActiveFor({ app, userId, enabledFlags }: AnnouncementAudience) {
    const user = sql<string | null>`${userId}::uuid`;
    return this.db
      .selectFrom('announcements')
      .selectAll()
      .where('expiresAt', '>', sql<Date>`now()`)
      .$if(userId === null, (qb) => qb.where('showSignedOut', '=', true))
      .where(sql<boolean>`(cardinality("apps") = 0 or ${app} = any("apps"))`)
      .where(
        sql<boolean>`(cardinality("connectionTypes") = 0 or exists (
          select 1 from "connections"
          where "connections"."userId" = ${user} and "connections"."type" = any("announcements"."connectionTypes")
        ))`,
      )
      .where(
        sql<boolean>`(cardinality("testingGroupIds") = 0 or exists (
          select 1 from "testingGroupMembers"
          where "testingGroupMembers"."userId" = ${user}
            and "testingGroupMembers"."testingGroupId" = any("announcements"."testingGroupIds")
        ))`,
      )
      .where(sql<boolean>`(cardinality("featureFlags") = 0 or "featureFlags" && ${enabledFlags}::varchar[])`)
      .orderBy('createdAt', 'desc')
      .execute();
  }
}
