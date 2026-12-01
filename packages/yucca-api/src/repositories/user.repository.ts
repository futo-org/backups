import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, Selectable, sql, Updateable } from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';
import { InjectKysely } from 'nestjs-kysely';
import { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import { ConnectionRepository } from 'src/repositories/connection.repository.js';
import { DiscordRepository } from 'src/repositories/discord.repository.js';
import { InviteCodeRepository } from 'src/repositories/inviteCode.repository.js';
import { inTransaction } from 'src/repositories/transaction.js';
import { UserAllowlistRepository } from 'src/repositories/userAllowlist.repository.js';
import { DB } from 'src/schema/index.js';
import { UserTable } from 'src/schema/tables/user.table.js';

export type RegistrationRepositories = {
  user: UserRepository;
  allowlist: UserAllowlistRepository;
  inviteCode: InviteCodeRepository;
  connection: ConnectionRepository;
  discord: DiscordRepository;
  billingAccount: BillingAccountRepository;
};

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
          connection: new ConnectionRepository(transaction),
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
        'connections.lastSeenAt as connectionLastSeenAt',
        jsonArrayFrom(
          eb
            .selectFrom('userFeatureFlagOverride')
            .select(['flag', 'value'])
            .whereRef('userFeatureFlagOverride.userId', '=', 'users.id'),
        )
          .$castTo<{ flag: string; value: boolean }[]>()
          .as('featureOverrides'),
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
}
