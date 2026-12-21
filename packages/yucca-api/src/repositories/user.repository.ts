import { TestingGroupScope } from '@common/server';
import { Injectable } from '@nestjs/common';
import { ExpressionBuilder, Insertable, Kysely, Selectable, sql, Updateable } from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';
import { InjectKysely } from 'nestjs-kysely';
import { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import { DiscordRepository } from 'src/repositories/discord.repository.js';
import { InviteCodeRepository } from 'src/repositories/inviteCode.repository.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { inTransaction } from 'src/repositories/transaction.js';
import { UserAllowlistRepository } from 'src/repositories/userAllowlist.repository.js';
import { DB } from 'src/schema/index.js';
import { AuditLogTable } from 'src/schema/tables/auditLog.table.js';
import { UserTable } from 'src/schema/tables/user.table.js';
import { toCursorPage } from 'src/utils/pagination.js';

export type UserSortField = 'createdAt' | 'email';

export type UserListOptions = {
  cursor?: string;
  limit: number;
  q?: string;
  sort: UserSortField;
  order: 'asc' | 'desc';
};

export type RegistrationRepositories = {
  user: UserRepository;
  allowlist: UserAllowlistRepository;
  inviteCode: InviteCodeRepository;
  discord: DiscordRepository;
  billingAccount: BillingAccountRepository;
};

export const featureOverrides = (eb: ExpressionBuilder<DB, 'users'>) =>
  jsonArrayFrom(
    eb
      .selectFrom('userFeatureFlagOverride')
      .select(['flag', 'value'])
      .whereRef('userFeatureFlagOverride.userId', '=', 'users.id'),
  )
    .$castTo<{ flag: string; value: boolean }[]>()
    .as('featureOverrides');

export const testingGroupScopes = (eb: ExpressionBuilder<DB, 'users'>) =>
  jsonArrayFrom(
    eb
      .selectFrom('testingGroupMembers')
      .innerJoin('testingGroups', 'testingGroups.id', 'testingGroupMembers.testingGroupId')
      .select(['testingGroups.stage', 'testingGroups.flags'])
      .whereRef('testingGroupMembers.userId', '=', 'users.id'),
  )
    .$castTo<TestingGroupScope[]>()
    .as('testingGroups');

type RegistrationUser = Pick<Selectable<UserTable>, 'id' | 'disabled'> & { joinedFamily?: boolean };

@Injectable()
export class UserRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  withRegistration(sub: string, operation: (repositories: RegistrationRepositories) => Promise<RegistrationUser>) {
    return inTransaction(
      this.db,
      async (transaction) => {
        await sql`SELECT pg_advisory_xact_lock(hashtext(${'registration:' + sub}))`.execute(transaction);
        return operation({
          user: new UserRepository(transaction),
          allowlist: new UserAllowlistRepository(transaction),
          inviteCode: new InviteCodeRepository(transaction),
          discord: new DiscordRepository(transaction),
          billingAccount: new BillingAccountRepository(transaction),
        });
      },
      { retryDeadlocks: true },
    );
  }

  create(user: Insertable<UserTable>) {
    return this.db.insertInto('users').values(user).returningAll().executeTakeFirstOrThrow();
  }

  getById(id: string) {
    return this.db
      .selectFrom('users')
      .select(['id', 'sub', 'name', 'email', 'disabled'])
      .where('id', '=', id)
      .executeTakeFirst();
  }

  get(id: string) {
    return this.db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  }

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

    return toCursorPage(rows, limit, (row) => row.id);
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

  async hasRepositories(userId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('repositories')
      .where('userId', '=', userId)
      .select('id')
      .limit(1)
      .executeTakeFirst();

    return row !== undefined;
  }

  async hasOpenBilling(userId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('billingCustomers')
      .where('billingCustomers.userId', '=', userId)
      .where((eb) =>
        eb.or([
          eb.exists(
            eb
              .selectFrom('billingSubscriptions')
              .whereRef('billingSubscriptions.billingCustomerId', '=', 'billingCustomers.id')
              .where('billingSubscriptions.endedAt', 'is', null),
          ),
          eb.exists(
            eb
              .selectFrom('billingCheckouts')
              .whereRef('billingCheckouts.billingCustomerId', '=', 'billingCustomers.id')
              .where('billingCheckouts.expiresAt', '>', new Date()),
          ),
        ]),
      )
      .select('billingCustomers.id')
      .limit(1)
      .executeTakeFirst();

    return row !== undefined;
  }

  getBySub(sub: string) {
    return this.db.selectFrom('users').select(['id', 'disabled']).where('sub', '=', sub).executeTakeFirst();
  }

  getByAccessToken(accessToken: string) {
    return this.db
      .selectFrom('sessions')
      .where('accessToken', '=', accessToken)
      .innerJoin('users', 'users.id', 'sessions.userId')
      .leftJoin('connections', 'connections.id', 'sessions.connectionId')
      .where('users.disabled', '=', false)
      .select((eb) => [
        'users.id',
        'users.sub',
        'users.name',
        'users.email',
        'sessions.id as sessionId',
        'sessions.connectionId as connectionId',
        'sessions.lastSeenAt as sessionLastSeenAt',
        'sessions.lastSeenIp as sessionLastSeenIp',
        'connections.lastSeenAt as connectionLastSeenAt',
        featureOverrides(eb),
        testingGroupScopes(eb),
      ])
      .executeTakeFirst();
  }

  getFeatureOverrides(userId: string) {
    return this.db
      .selectFrom('userFeatureFlagOverride')
      .select(['flag', 'value'])
      .where('userId', '=', userId)
      .execute();
  }

  getTestingGroupScopes(userId: string): Promise<TestingGroupScope[]> {
    return this.db
      .selectFrom('testingGroupMembers')
      .innerJoin('testingGroups', 'testingGroups.id', 'testingGroupMembers.testingGroupId')
      .select(['testingGroups.stage', 'testingGroups.flags'])
      .where('testingGroupMembers.userId', '=', userId)
      .execute();
  }

  withTransaction<T>(operation: (users: UserRepository) => Promise<T>) {
    return inTransaction(this.db, (transaction) => operation(new UserRepository(transaction)));
  }

  async getAllSubs() {
    const rows = await this.db.selectFrom('users').select('sub').forUpdate().execute();
    return rows.map(({ sub }) => sub);
  }

  async updateSub(from: string, to: string) {
    await this.db.updateTable('users').set({ sub: to }).where('sub', '=', from).execute();
  }

  update(id: string, user: Updateable<UserTable>) {
    return this.db
      .updateTable('users')
      .set(user)
      .where('id', '=', sql<string>`${id}::uuid`)
      .returning('id')
      .executeTakeFirst();
  }

  requestDeletion(id: string, audit: Insertable<AuditLogTable>) {
    return this.db.transaction().execute(async (transaction) => {
      await transaction
        .updateTable('users')
        .set((eb) => ({ disabled: true, deletionRequestedAt: eb.fn.coalesce('deletionRequestedAt', sql<Date>`now()`) }))
        .where('id', '=', id)
        .execute();
      await transaction.deleteFrom('sessions').where('userId', '=', id).execute();
      await transaction.insertInto('auditLog').values(audit).execute();
    });
  }

  getDueForDeletion(requestedBefore: Date) {
    return this.db
      .selectFrom('users')
      .select('id')
      .where('deletionRequestedAt', '<=', requestedBefore)
      .orderBy('deletionRequestedAt')
      .execute();
  }

  delete(id: string) {
    return this.db.transaction().execute((transaction) => new UserRepository(transaction).deleteRows(id));
  }

  deleteAccount(id: string, purgedRepositoryIds: string[]) {
    return this.db.transaction().execute(async (transaction) => {
      if (purgedRepositoryIds.length > 0) {
        await new RepositoryRepository(transaction).recordFinalMeterReadings(purgedRepositoryIds);
        await transaction.deleteFrom('repositories').where('id', 'in', purgedRepositoryIds).execute();
      }
      await new UserRepository(transaction).deleteRows(id);
    });
  }

  private async deleteRows(id: string) {
    await this.db
      .updateTable('storageOfferClaims')
      .set({ emailTemplate: null, emailDueAt: null })
      .where('userId', '=', id)
      .execute();
    await this.db.deleteFrom('users').where('id', '=', id).execute();
    await this.db
      .updateTable('billingAccountMemberHistory')
      .set({ leftAt: new Date() })
      .where((eb) => eb.or([eb('userId', '=', id), eb('ownerId', '=', id)]))
      .where('leftAt', 'is', null)
      .execute();
  }
}
