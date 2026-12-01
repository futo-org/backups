import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { inTransaction } from 'src/repositories/transaction.js';
import { DB } from 'src/schema/index.js';
import { BillingAccountInviteTable } from 'src/schema/tables/billingAccountInvite.table.js';

export type Membership = { billingAccountId: string; ownerId: string };

@Injectable()
export class BillingAccountRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  withTransaction<T>(operation: (billingAccounts: BillingAccountRepository) => Promise<T>) {
    return inTransaction(this.db, (transaction) => operation(new BillingAccountRepository(transaction)), {
      retryDeadlocks: true,
    });
  }

  getMembership(userId: string, { forUpdate = false } = {}): Promise<Membership | undefined> {
    return this.db
      .selectFrom('billingAccountMembers')
      .innerJoin('billingAccounts', 'billingAccounts.id', 'billingAccountMembers.billingAccountId')
      .select(['billingAccountMembers.billingAccountId', 'billingAccounts.ownerId'])
      .where('billingAccountMembers.userId', '=', userId)
      .$if(forUpdate, (qb) => qb.forUpdate())
      .executeTakeFirst();
  }

  async getOrCreateMembership(userId: string, options: { forUpdate?: boolean } = {}): Promise<Membership> {
    const existing = await this.getMembership(userId, options);
    if (existing) {
      return existing;
    }

    await this.db
      .insertInto('billingAccounts')
      .values({ ownerId: userId })
      .onConflict((oc) => oc.column('ownerId').doNothing())
      .execute();
    const owned = await this.db
      .selectFrom('billingAccounts')
      .select('id')
      .where('ownerId', '=', userId)
      .executeTakeFirstOrThrow();
    await this.db
      .insertInto('billingAccountMembers')
      .values({ userId, billingAccountId: owned.id })
      .onConflict((oc) => oc.column('userId').doNothing())
      .execute();

    const membership = await this.getMembership(userId, options);
    if (!membership) {
      throw new Error(`Failed to create a billing account for user ${userId}`);
    }
    return membership;
  }

  async lockAccounts(ids: string[]) {
    await this.db
      .selectFrom('billingAccounts')
      .select('id')
      .where('id', 'in', [...new Set(ids)].toSorted())
      .orderBy('id')
      .forUpdate()
      .execute();
  }

  getMembers(billingAccountId: string) {
    return this.db
      .selectFrom('billingAccountMembers')
      .innerJoin('users', 'users.id', 'billingAccountMembers.userId')
      .select(['users.id', 'users.name', 'users.email', 'billingAccountMembers.joinedAt'])
      .select((eb) =>
        eb
          .selectFrom('connections')
          .innerJoin('connectionMetrics', 'connectionMetrics.connectionId', 'connections.id')
          .select((inner) =>
            inner.fn.coalesce(inner.fn.sum<string>('connectionMetrics.billableBytes'), sql`0`).as('sum'),
          )
          .whereRef('connections.userId', '=', 'users.id')
          .as('billableBytes'),
      )
      .where('billingAccountMembers.billingAccountId', '=', billingAccountId)
      .orderBy('billingAccountMembers.joinedAt', 'asc')
      .orderBy('users.id', 'asc')
      .execute();
  }

  async countMembers(billingAccountId: string): Promise<number> {
    const { count } = await this.db
      .selectFrom('billingAccountMembers')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('billingAccountId', '=', billingAccountId)
      .executeTakeFirstOrThrow();
    return Number(count);
  }

  async moveMember(userId: string, billingAccountId: string) {
    await this.db
      .insertInto('billingAccountMembers')
      .values({ userId, billingAccountId })
      .onConflict((oc) => oc.column('userId').doUpdateSet({ billingAccountId, joinedAt: new Date() }))
      .execute();
  }

  async createAccount(ownerId: string) {
    const { id } = await this.db
      .insertInto('billingAccounts')
      .values({ ownerId })
      .returning('id')
      .executeTakeFirstOrThrow();
    return id;
  }

  async deleteAccount(id: string) {
    await this.db.deleteFrom('billingAccounts').where('id', '=', id).execute();
  }

  createInvite(invite: Insertable<BillingAccountInviteTable>) {
    return this.db.insertInto('billingAccountInvites').values(invite).returningAll().executeTakeFirstOrThrow();
  }

  getPendingInvites(billingAccountId: string) {
    return this.db
      .selectFrom('billingAccountInvites')
      .selectAll()
      .where('billingAccountId', '=', billingAccountId)
      .where('acceptedAt', 'is', null)
      .where('revokedAt', 'is', null)
      .where('expiresAt', '>', new Date())
      .orderBy('createdAt', 'asc')
      .execute();
  }

  getPendingInviteByTokenHash(tokenHash: string, { forUpdate = false } = {}) {
    return this.db
      .selectFrom('billingAccountInvites')
      .innerJoin('billingAccounts', 'billingAccounts.id', 'billingAccountInvites.billingAccountId')
      .innerJoin('users', 'users.id', 'billingAccounts.ownerId')
      .select([
        'billingAccountInvites.id',
        'billingAccountInvites.billingAccountId',
        'billingAccountInvites.email',
        'billingAccountInvites.expiresAt',
        'users.name as ownerName',
      ])
      .where('billingAccountInvites.tokenHash', '=', tokenHash)
      .where('billingAccountInvites.acceptedAt', 'is', null)
      .where('billingAccountInvites.revokedAt', 'is', null)
      .where('billingAccountInvites.expiresAt', '>', new Date())
      .$if(forUpdate, (qb) => qb.forUpdate('billingAccountInvites'))
      .executeTakeFirst();
  }

  async revokePendingInvites(billingAccountId: string, { id, email }: { id?: string; email?: string }) {
    const { numUpdatedRows } = await this.db
      .updateTable('billingAccountInvites')
      .set({ revokedAt: new Date() })
      .where('billingAccountId', '=', billingAccountId)
      .$if(id !== undefined, (qb) => qb.where('id', '=', id!))
      .$if(email !== undefined, (qb) => qb.where((eb) => eb(eb.fn('lower', ['email']), '=', email!.toLowerCase())))
      .where('acceptedAt', 'is', null)
      .where('revokedAt', 'is', null)
      .executeTakeFirst();
    return Number(numUpdatedRows) > 0;
  }

  async markInviteAccepted(id: string, userId: string) {
    await this.db
      .updateTable('billingAccountInvites')
      .set({ acceptedAt: new Date(), acceptedByUserId: userId })
      .where('id', '=', id)
      .execute();
  }

  async markInviteEmailSent(id: string) {
    await this.db.updateTable('billingAccountInvites').set({ emailSentAt: new Date() }).where('id', '=', id).execute();
  }
}
