import { Injectable } from '@nestjs/common';
import { Insertable, Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { inTransaction } from 'src/repositories/transaction.js';
import { featureOverrides, testingGroupScopes } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { ApiTokenTable } from 'src/schema/tables/apiToken.table.js';

const columns = ['id', 'name', 'prefix', 'scopes', 'expiresAt', 'createdAt', 'lastUsedAt', 'lastUsedIp'] as const;

@Injectable()
export class ApiTokenRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  createWithinLimit(token: Insertable<ApiTokenTable>, limit: number) {
    return inTransaction(this.db, async (transaction) => {
      await transaction.selectFrom('users').select('id').where('id', '=', token.userId).forUpdate().execute();

      const { count } = await transaction
        .selectFrom('apiTokens')
        .select((eb) => eb.fn.countAll<string>().as('count'))
        .where('userId', '=', token.userId)
        .executeTakeFirstOrThrow();
      if (Number(count) >= limit) {
        return;
      }

      return transaction.insertInto('apiTokens').values(token).returning(columns).executeTakeFirstOrThrow();
    });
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

  renameOwned(userId: string, id: string, name: string) {
    return this.db
      .updateTable('apiTokens')
      .set({ name })
      .where('id', '=', id)
      .where('userId', '=', userId)
      .returning(columns)
      .executeTakeFirst();
  }

  rotateOwned(
    userId: string,
    id: string,
    secret: Pick<Insertable<ApiTokenTable>, 'tokenHash' | 'prefix' | 'expiresAt'>,
  ) {
    return inTransaction(this.db, async (transaction) => {
      const previous = await transaction
        .selectFrom('apiTokens')
        .select('tokenHash')
        .where('id', '=', id)
        .where('userId', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      if (!previous) {
        return;
      }

      const token = await transaction
        .updateTable('apiTokens')
        .set({ ...secret, lastUsedAt: null, lastUsedIp: null })
        .where('id', '=', id)
        .returning(columns)
        .executeTakeFirstOrThrow();
      return { token, previousTokenHash: previous.tokenHash };
    });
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
