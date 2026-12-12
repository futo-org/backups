import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, sql, Updateable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { InviteSource, InviteState } from 'src/constants.js';
import { inTransaction } from 'src/repositories/transaction.js';
import { DB } from 'src/schema/index.js';
import { UserAllowlistTable } from 'src/schema/tables/userAllowlist.table.js';
import { toCursorPage } from 'src/utils/pagination.js';

export type InviteCount = {
  source: InviteSource;
  state: InviteState;
  count: number;
};

@Injectable()
export class UserAllowlistRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  create(entry: Insertable<UserAllowlistTable>) {
    return this.db.insertInto('userAllowlist').values(entry).returningAll().executeTakeFirstOrThrow();
  }

  async list({ cursor, limit }: { cursor?: string; limit: number }) {
    const rows = await this.db
      .selectFrom('userAllowlist')
      .selectAll()
      .orderBy('id', 'asc')
      .limit(limit + 1)
      .$if(cursor !== undefined, (qb) => qb.where('id', '>', cursor!))
      .execute();

    return toCursorPage(rows, limit, (row) => row.id);
  }

  getByEmail(email: string) {
    return this.db.selectFrom('userAllowlist').selectAll().where('email', '=', email).executeTakeFirst();
  }

  oldestStaged(count: number) {
    return this.db
      .selectFrom('userAllowlist')
      .selectAll()
      .where('invited', '=', false)
      .orderBy('createdAt', 'asc')
      .limit(count)
      .execute();
  }

  async countInvites(): Promise<InviteCount[]> {
    const rows = await this.db
      .selectFrom('userAllowlist')
      .select((eb) => [
        eb
          .case()
          .when('discordUserId', 'is not', null)
          .then('discord' as InviteSource)
          .when('inviteEmailSentAt', 'is not', null)
          .then('email' as InviteSource)
          .else('other' as InviteSource)
          .end()
          .as('source'),
        eb
          .case()
          .when('inviteUsed', '=', true)
          .then('used' as InviteState)
          .when('invited', '=', true)
          .then('invited' as InviteState)
          .else('staged' as InviteState)
          .end()
          .as('state'),
        eb.fn.countAll<string>().as('count'),
      ])
      .groupBy(['source', 'state'])
      .execute();

    return rows.map(({ source, state, count }) => ({ source, state, count: Number(count) }));
  }

  markUsed(id: string) {
    return this.consume('id', id);
  }

  consumeInviteCode(inviteCode: string) {
    return this.consume('inviteCode', inviteCode);
  }

  private consume(field: 'id' | 'inviteCode', value: string) {
    return inTransaction(this.db, async (trx) => {
      const entry = await trx.selectFrom('userAllowlist').selectAll().where(field, '=', value).executeTakeFirst();
      if (!entry) {
        return;
      }
      if (entry.discordUserId) {
        await sql`SELECT pg_advisory_xact_lock(hashtext(${entry.discordUserId}))`.execute(trx);
      }
      if (entry.batchId) {
        await sql`SELECT pg_advisory_xact_lock(hashtext(${entry.batchId}))`.execute(trx);
      }
      const consumed = await trx
        .updateTable('userAllowlist')
        .set({ inviteUsed: true, inviteUsedAt: sql<Date>`clock_timestamp()` })
        .where('id', '=', entry.id)
        .where(field, '=', value)
        .where('inviteUsed', '=', false)
        .where((eb) =>
          eb.or([
            eb('batchId', 'is', null),
            eb.exists(
              eb
                .selectFrom('discordLinkRequests')
                .select('id')
                .whereRef('allowlistId', '=', 'userAllowlist.id')
                .where('expiresAt', '>', sql<Date>`clock_timestamp()`),
            ),
          ]),
        )
        .returning('id')
        .executeTakeFirst();
      if (consumed) {
        await trx.deleteFrom('discordLinkRequests').where('allowlistId', '=', consumed.id).execute();
      }
      return consumed;
    });
  }

  update(id: string, entry: Updateable<UserAllowlistTable>) {
    return this.db
      .updateTable('userAllowlist')
      .where('id', '=', id)
      .set(entry)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  deleteByEmail(email: string) {
    return this.db.deleteFrom('userAllowlist').where('email', '=', email).returning('id').executeTakeFirst();
  }
}
