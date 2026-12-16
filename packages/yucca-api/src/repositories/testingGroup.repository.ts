import { Injectable } from '@nestjs/common';
import { ExpressionBuilder, Insertable, Kysely, sql, Updateable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { inTransaction } from 'src/repositories/transaction.js';
import { DB } from 'src/schema/index.js';
import { TestingGroupTable } from 'src/schema/tables/testingGroup.table.js';
import { TestingGroupInviteLinkTable } from 'src/schema/tables/testingGroupInviteLink.table.js';

export type TestingGroupJoinResult = 'joined' | 'already-member' | 'invalid';

const usableLink = (eb: ExpressionBuilder<DB, 'testingGroupInviteLinks'>) =>
  eb.and([
    eb('testingGroupInviteLinks.revokedAt', 'is', null),
    eb.or([
      eb('testingGroupInviteLinks.expiresAt', 'is', null),
      eb('testingGroupInviteLinks.expiresAt', '>', sql<Date>`clock_timestamp()`),
    ]),
    eb.or([
      eb('testingGroupInviteLinks.maxUses', 'is', null),
      eb('testingGroupInviteLinks.uses', '<', eb.ref('testingGroupInviteLinks.maxUses')),
    ]),
  ]);

@Injectable()
export class TestingGroupRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  list() {
    return this.db
      .selectFrom('testingGroups')
      .selectAll('testingGroups')
      .select((eb) =>
        eb
          .selectFrom('testingGroupMembers')
          .select((count) => count.fn.countAll<string>().as('count'))
          .whereRef('testingGroupMembers.testingGroupId', '=', 'testingGroups.id')
          .as('memberCount'),
      )
      .orderBy('testingGroups.name', 'asc')
      .execute();
  }

  get(id: string) {
    return this.db
      .selectFrom('testingGroups')
      .selectAll()
      .where('id', '=', sql<string>`${id}::uuid`)
      .executeTakeFirst();
  }

  async isNameTaken(name: string, exceptId?: string) {
    const row = await this.db
      .selectFrom('testingGroups')
      .select('id')
      .where(sql<string>`lower("name")`, '=', name.toLowerCase())
      .$if(exceptId !== undefined, (qb) => qb.where('id', '!=', sql<string>`${exceptId}::uuid`))
      .executeTakeFirst();
    return row !== undefined;
  }

  create(group: Insertable<TestingGroupTable>) {
    return this.db.insertInto('testingGroups').values(group).returningAll().executeTakeFirstOrThrow();
  }

  update(id: string, group: Updateable<TestingGroupTable>) {
    return this.db
      .updateTable('testingGroups')
      .set({ ...group, updatedAt: new Date() })
      .where('id', '=', sql<string>`${id}::uuid`)
      .returningAll()
      .executeTakeFirst();
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.db
      .deleteFrom('testingGroups')
      .where('id', '=', sql<string>`${id}::uuid`)
      .executeTakeFirst();
    return result.numDeletedRows > 0n;
  }

  listMembers(testingGroupId: string) {
    return this.db
      .selectFrom('testingGroupMembers')
      .innerJoin('users', 'users.id', 'testingGroupMembers.userId')
      .leftJoin('testingGroupInviteLinks', 'testingGroupInviteLinks.id', 'testingGroupMembers.inviteLinkId')
      .select([
        'testingGroupMembers.userId',
        'users.email',
        'users.name',
        'testingGroupMembers.addedBy',
        'testingGroupMembers.inviteLinkId',
        'testingGroupInviteLinks.label as inviteLinkLabel',
        'testingGroupMembers.createdAt',
      ])
      .where('testingGroupMembers.testingGroupId', '=', sql<string>`${testingGroupId}::uuid`)
      .orderBy('testingGroupMembers.createdAt', 'desc')
      .execute();
  }

  async countMembers(testingGroupId: string): Promise<number> {
    const { count } = await this.db
      .selectFrom('testingGroupMembers')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('testingGroupId', '=', sql<string>`${testingGroupId}::uuid`)
      .executeTakeFirstOrThrow();
    return Number(count);
  }

  async addMembers(testingGroupId: string, userIds: string[], addedBy: string): Promise<string[]> {
    if (userIds.length === 0) {
      return [];
    }
    const rows = await this.db
      .insertInto('testingGroupMembers')
      .values(userIds.map((userId) => ({ testingGroupId, userId, addedBy })))
      .onConflict((oc) => oc.columns(['testingGroupId', 'userId']).doNothing())
      .returning('userId')
      .execute();
    return rows.map((row) => row.userId);
  }

  async removeMember(testingGroupId: string, userId: string): Promise<boolean> {
    const result = await this.db
      .deleteFrom('testingGroupMembers')
      .where('testingGroupId', '=', sql<string>`${testingGroupId}::uuid`)
      .where('userId', '=', sql<string>`${userId}::uuid`)
      .executeTakeFirst();
    return result.numDeletedRows > 0n;
  }

  getUsers(ids: string[]) {
    return this.db.selectFrom('users').select(['id', 'email', 'disabled']).where('id', 'in', ids).execute();
  }

  listLinks(testingGroupId: string) {
    return this.db
      .selectFrom('testingGroupInviteLinks')
      .selectAll()
      .where('testingGroupId', '=', sql<string>`${testingGroupId}::uuid`)
      .orderBy('createdAt', 'desc')
      .execute();
  }

  getLink(testingGroupId: string, id: string) {
    return this.db
      .selectFrom('testingGroupInviteLinks')
      .selectAll()
      .where('testingGroupId', '=', sql<string>`${testingGroupId}::uuid`)
      .where('id', '=', sql<string>`${id}::uuid`)
      .executeTakeFirst();
  }

  createLink(link: Insertable<TestingGroupInviteLinkTable>) {
    return this.db.insertInto('testingGroupInviteLinks').values(link).returningAll().executeTakeFirstOrThrow();
  }

  async revokeLink(id: string) {
    await this.db
      .updateTable('testingGroupInviteLinks')
      .set({ revokedAt: new Date() })
      .where('id', '=', sql<string>`${id}::uuid`)
      .where('revokedAt', 'is', null)
      .execute();
  }

  getUsableLink(token: string) {
    return this.db
      .selectFrom('testingGroupInviteLinks')
      .innerJoin('testingGroups', 'testingGroups.id', 'testingGroupInviteLinks.testingGroupId')
      .select(['testingGroups.id', 'testingGroups.name', 'testingGroups.description'])
      .where('testingGroupInviteLinks.token', '=', token)
      .where(usableLink)
      .executeTakeFirst();
  }

  join(token: string, userId: string): Promise<TestingGroupJoinResult> {
    return inTransaction(this.db, async (db) => {
      const link = await db
        .selectFrom('testingGroupInviteLinks')
        .select(['id', 'testingGroupId'])
        .where('token', '=', token)
        .where(usableLink)
        .forUpdate()
        .executeTakeFirst();
      if (!link) {
        return 'invalid';
      }

      const added = await db
        .insertInto('testingGroupMembers')
        .values({ testingGroupId: link.testingGroupId, userId, inviteLinkId: link.id, addedBy: 'invite-link' })
        .onConflict((oc) => oc.columns(['testingGroupId', 'userId']).doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!added) {
        return 'already-member';
      }

      await db
        .updateTable('testingGroupInviteLinks')
        .set((eb) => ({ uses: eb('uses', '+', 1) }))
        .where('id', '=', link.id)
        .execute();
      return 'joined';
    });
  }

  listForUser(userId: string) {
    return this.db
      .selectFrom('testingGroupMembers')
      .innerJoin('testingGroups', 'testingGroups.id', 'testingGroupMembers.testingGroupId')
      .select([
        'testingGroups.id',
        'testingGroups.name',
        'testingGroups.stage',
        'testingGroups.flags',
        'testingGroupMembers.createdAt as joinedAt',
      ])
      .where('testingGroupMembers.userId', '=', sql<string>`${userId}::uuid`)
      .orderBy('testingGroups.name', 'asc')
      .execute();
  }
}
