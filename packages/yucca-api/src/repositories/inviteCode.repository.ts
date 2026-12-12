import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from 'src/schema/index.js';
import { InviteCodeTable } from 'src/schema/tables/inviteCode.table.js';

export type InviteCodeUsage = {
  name: string;
  uses: number;
  maxUses: number | null;
};

@Injectable()
export class InviteCodeRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  async create(inviteCode: Insertable<InviteCodeTable>) {
    const { id } = await this.db.insertInto('inviteCodes').values(inviteCode).returning('id').executeTakeFirstOrThrow();
    return (await this.get(id))!;
  }

  list() {
    return this.withUses().orderBy('inviteCodes.createdAt', 'desc').execute();
  }

  get(id: string) {
    return this.withUses()
      .where('inviteCodes.id', '=', sql<string>`${id}::uuid`)
      .executeTakeFirst();
  }

  listRedemptions(inviteCodeId: string) {
    return this.db
      .selectFrom('inviteCodeRedemptions')
      .leftJoin('users', 'users.id', 'inviteCodeRedemptions.userId')
      .select(['inviteCodeRedemptions.userId', 'users.email', 'inviteCodeRedemptions.createdAt'])
      .where('inviteCodeRedemptions.inviteCodeId', '=', sql<string>`${inviteCodeId}::uuid`)
      .orderBy('inviteCodeRedemptions.createdAt', 'desc')
      .execute();
  }

  async isTaken({ name, code }: { name: string; code: string }) {
    const [inviteCode, allowlistEntry] = await Promise.all([
      this.db
        .selectFrom('inviteCodes')
        .select('id')
        .where((eb) => eb.or([eb('name', '=', name), eb('code', '=', code)]))
        .executeTakeFirst(),
      this.db.selectFrom('userAllowlist').select('id').where('inviteCode', '=', code).executeTakeFirst(),
    ]);
    return inviteCode !== undefined || allowlistEntry !== undefined;
  }

  async revoke(id: string) {
    await this.db
      .updateTable('inviteCodes')
      .set({ revokedAt: new Date() })
      .where('id', '=', sql<string>`${id}::uuid`)
      .where('revokedAt', 'is', null)
      .execute();
  }

  private withUses() {
    return this.db
      .selectFrom('inviteCodes')
      .leftJoin('inviteCodeRedemptions', 'inviteCodeRedemptions.inviteCodeId', 'inviteCodes.id')
      .selectAll('inviteCodes')
      .select((eb) => eb.fn.count<string>('inviteCodeRedemptions.id').as('uses'))
      .groupBy('inviteCodes.id');
  }

  async countUses(): Promise<InviteCodeUsage[]> {
    const rows = await this.db
      .selectFrom('inviteCodes')
      .leftJoin('inviteCodeRedemptions', 'inviteCodeRedemptions.inviteCodeId', 'inviteCodes.id')
      .select(['inviteCodes.name', 'inviteCodes.maxUses'])
      .select((eb) => eb.fn.count<string>('inviteCodeRedemptions.id').as('uses'))
      .groupBy('inviteCodes.id')
      .execute();

    return rows.map(({ name, maxUses, uses }) => ({ name, maxUses, uses: Number(uses) }));
  }

  // The row lock is held until the registration transaction records its
  // redemption, so concurrent sign-ups cannot overshoot maxUses.
  async claim(code: string): Promise<string | undefined> {
    const inviteCode = await this.db
      .selectFrom('inviteCodes')
      .select(['id', 'maxUses'])
      .where('code', '=', code)
      .where('revokedAt', 'is', null)
      .where((eb) => eb.or([eb('expiresAt', 'is', null), eb('expiresAt', '>', sql<Date>`clock_timestamp()`)]))
      .forUpdate()
      .executeTakeFirst();
    if (!inviteCode) {
      return;
    }

    if (inviteCode.maxUses !== null) {
      const { uses } = await this.db
        .selectFrom('inviteCodeRedemptions')
        .select((eb) => eb.fn.countAll<string>().as('uses'))
        .where('inviteCodeId', '=', inviteCode.id)
        .executeTakeFirstOrThrow();
      if (Number(uses) >= inviteCode.maxUses) {
        return;
      }
    }

    return inviteCode.id;
  }

  async recordRedemption(inviteCodeId: string, userId: string): Promise<void> {
    await this.db.insertInto('inviteCodeRedemptions').values({ inviteCodeId, userId }).execute();
  }
}
