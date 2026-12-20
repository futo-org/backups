import { Injectable } from '@nestjs/common';
import { Insertable, Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { featureOverrides, testingGroupScopes } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { ApiTokenTable } from 'src/schema/tables/apiToken.table.js';

const columns = ['id', 'name', 'prefix', 'scopes', 'expiresAt', 'createdAt', 'lastUsedAt', 'lastUsedIp'] as const;

@Injectable()
export class ApiTokenRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  create(token: Insertable<ApiTokenTable>) {
    return this.db.insertInto('apiTokens').values(token).returning(columns).executeTakeFirstOrThrow();
  }

  getByUser(userId: string) {
    return this.db
      .selectFrom('apiTokens')
      .select(columns)
      .where('userId', '=', userId)
      .orderBy('createdAt', 'desc')
      .orderBy('id')
      .execute();
  }

  async countByUser(userId: string) {
    const { count } = await this.db
      .selectFrom('apiTokens')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('userId', '=', userId)
      .executeTakeFirstOrThrow();
    return Number(count);
  }

  getByHash(tokenHash: string) {
    return this.db
      .selectFrom('apiTokens')
      .innerJoin('users', 'users.id', 'apiTokens.userId')
      .where('apiTokens.tokenHash', '=', tokenHash)
      .where('users.disabled', '=', false)
      .select((eb) => [
        'users.id',
        'users.name',
        'users.email',
        'apiTokens.id as apiTokenId',
        'apiTokens.scopes',
        'apiTokens.expiresAt',
        'apiTokens.lastUsedAt',
        'apiTokens.lastUsedIp',
        featureOverrides(eb),
        testingGroupScopes(eb),
      ])
      .executeTakeFirst();
  }

  touch(id: string, lastUsedIp: string | null) {
    return this.db.updateTable('apiTokens').set({ lastUsedAt: new Date(), lastUsedIp }).where('id', '=', id).execute();
  }

  async deleteOwned(userId: string, id: string) {
    const row = await this.db
      .deleteFrom('apiTokens')
      .where('id', '=', id)
      .where('userId', '=', userId)
      .returning('tokenHash')
      .executeTakeFirst();
    return row?.tokenHash;
  }
}
