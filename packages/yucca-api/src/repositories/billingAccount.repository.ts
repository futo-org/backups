import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { inTransaction } from 'src/repositories/transaction.js';
import { DB } from 'src/schema/index.js';
import { AuditLogTable } from 'src/schema/tables/auditLog.table.js';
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

  async lockUser(userId: string) {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${'billing-account:' + userId}))`.execute(this.db);
  }

  getOrCreateMembership(userId: string, options: { forUpdate?: boolean } = {}): Promise<Membership> {
    return this.withTransaction(async (billingAccounts) => {
      await billingAccounts.lockUser(userId);
      const existing = await billingAccounts.getMembership(userId, options);
      if (existing) {
        return existing;
      }

      await billingAccounts.moveMember(userId, await billingAccounts.getOrCreateOwnedAccount(userId));

      const membership = await billingAccounts.getMembership(userId, options);
      if (!membership) {
        throw new Error(`Failed to create a billing account for user ${userId}`);
      }
      return membership;
    });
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

  async countBackups(ownerId: string): Promise<number> {
    const { count } = await this.db
      .selectFrom('repositories')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where((eb) =>
        eb.or([
          eb('repositories.userId', '=', ownerId),
          eb(
            'repositories.userId',
            'in',
            eb
              .selectFrom('billingAccountMembers')
              .innerJoin('billingAccounts', 'billingAccounts.id', 'billingAccountMembers.billingAccountId')
              .select('billingAccountMembers.userId')
              .where('billingAccounts.ownerId', '=', ownerId),
          ),
        ]),
      )
      .executeTakeFirstOrThrow();

    return Number(count);
  }

  async sumBillableBytes(ownerId: string): Promise<number> {
    const usage = await this.sumBillableBytesByOwner([ownerId]);
    return usage.get(ownerId) ?? 0;
  }

  async sumBillableBytesForUsers(userIds: string[]) {
    const { bytes } = await this.db
      .selectFrom('connections')
      .innerJoin('connectionMetrics', 'connectionMetrics.connectionId', 'connections.id')
      .select((eb) => eb.fn.sum<string>('connectionMetrics.billableBytes').as('bytes'))
      .where('connections.userId', 'in', userIds)
      .executeTakeFirstOrThrow();
    return Number(bytes ?? 0);
  }

  sumBillableBytesByOwner(ownerIds: string[]) {
    return this.sumConnectionMetrics(ownerIds, 'billableBytes');
  }

  private async sumConnectionMetrics(
    ownerIds: string[],
    metric: 'billableBytes' | 'sizeBytes',
  ): Promise<Map<string, number>> {
    if (ownerIds.length === 0) {
      return new Map();
    }

    const payers = this.db
      .selectFrom('users')
      .select(['id as ownerId', 'id as userId'])
      .where('id', 'in', ownerIds)
      .union(
        this.db
          .selectFrom('billingAccountMembers')
          .innerJoin('billingAccounts', 'billingAccounts.id', 'billingAccountMembers.billingAccountId')
          .select(['billingAccounts.ownerId', 'billingAccountMembers.userId'])
          .where('billingAccounts.ownerId', 'in', ownerIds),
      );
    const rows = await this.db
      .selectFrom(payers.as('members'))
      .innerJoin('connections', 'connections.userId', 'members.userId')
      .innerJoin('connectionMetrics', 'connectionMetrics.connectionId', 'connections.id')
      .select(['members.ownerId as id', (eb) => eb.fn.sum<string>(`connectionMetrics.${metric}`).as('bytes')])
      .groupBy('members.ownerId')
      .execute();

    return new Map(rows.map(({ id, bytes }) => [id, Number(bytes ?? 0)]));
  }

  sumStoredBytesByOwner(ownerIds: string[]) {
    return this.sumConnectionMetrics(ownerIds, 'sizeBytes');
  }

  async sumStoredBytes(ownerId: string): Promise<number> {
    const usage = await this.sumConnectionMetrics([ownerId], 'sizeBytes');
    return usage.get(ownerId) ?? 0;
  }

  async getFamilyMemberIds(): Promise<Set<string>> {
    const members = await this.db
      .selectFrom('billingAccountMembers')
      .innerJoin('billingAccounts', 'billingAccounts.id', 'billingAccountMembers.billingAccountId')
      .select('billingAccountMembers.userId')
      .whereRef('billingAccounts.ownerId', '!=', 'billingAccountMembers.userId')
      .execute();

    return new Set(members.map(({ userId }) => userId));
  }

  async countMembers(billingAccountId: string): Promise<number> {
    const { count } = await this.db
      .selectFrom('billingAccountMembers')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('billingAccountId', '=', billingAccountId)
      .executeTakeFirstOrThrow();
    return Number(count);
  }

  moveMember(userId: string, billingAccountId: string) {
    const joinedAt = new Date();

    return inTransaction(this.db, async (transaction) => {
      await transaction
        .insertInto('billingAccountMembers')
        .values({ userId, billingAccountId, joinedAt })
        .onConflict((oc) => oc.column('userId').doUpdateSet({ billingAccountId, joinedAt }))
        .execute();
      await transaction
        .updateTable('billingAccountMemberHistory')
        .set({ leftAt: joinedAt })
        .where('userId', '=', userId)
        .where('leftAt', 'is', null)
        .execute();
      await transaction
        .insertInto('billingAccountMemberHistory')
        .columns(['userId', 'ownerId', 'joinedAt'])
        .expression((eb) =>
          eb
            .selectFrom('billingAccounts')
            .select(({ val }) => [val(userId).$castTo<string>().as('userId'), 'ownerId', val(joinedAt).as('joinedAt')])
            .where('id', '=', billingAccountId),
        )
        .execute();
    });
  }

  getOwnersLeftSince(userId: string, since: Date) {
    return this.db
      .selectFrom('billingAccountMemberHistory')
      .select('ownerId')
      .where('userId', '=', userId)
      .where('ownerId', '!=', userId)
      .where('leftAt', '>=', since)
      .execute()
      .then((stays) => stays.map(({ ownerId }) => ownerId));
  }

  async getLastLeftFamilyAt(userId: string) {
    const stay = await this.db
      .selectFrom('billingAccountMemberHistory')
      .innerJoin('users as owner', 'owner.id', 'billingAccountMemberHistory.ownerId')
      .select('billingAccountMemberHistory.leftAt')
      .where('billingAccountMemberHistory.userId', '=', userId)
      .where('billingAccountMemberHistory.ownerId', '!=', userId)
      .where('billingAccountMemberHistory.leftAt', 'is not', null)
      .where('billingAccountMemberHistory.waitLiftedAt', 'is', null)
      .orderBy('billingAccountMemberHistory.leftAt', 'desc')
      .limit(1)
      .executeTakeFirst();

    return stay?.leftAt ?? null;
  }

  async getOrCreateOwnedAccount(ownerId: string) {
    await this.db
      .insertInto('billingAccounts')
      .values({ ownerId })
      .onConflict((oc) => oc.column('ownerId').doNothing())
      .execute();
    const { id } = await this.db
      .selectFrom('billingAccounts')
      .select('id')
      .where('ownerId', '=', ownerId)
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

  getLatestWaitingDeparture(userId: string, leftSince: Date) {
    return this.pendingWaits(userId, leftSince).select('leftAt').orderBy('leftAt', 'desc').executeTakeFirst();
  }

  private pendingWaits(userId: string, leftSince: Date) {
    return this.db
      .selectFrom('billingAccountMemberHistory')
      .where('userId', '=', userId)
      .where('ownerId', '!=', userId)
      .where('ownerId', 'in', (eb) => eb.selectFrom('users').select('users.id'))
      .where('leftAt', '>', leftSince)
      .where('waitLiftedAt', 'is', null);
  }

  liftRejoinWait(userId: string, leftSince: Date, audit: Insertable<AuditLogTable>): Promise<boolean> {
    return this.db.transaction().execute(async (transaction) => {
      const { numUpdatedRows } = await transaction
        .updateTable('billingAccountMemberHistory')
        .set({ waitLiftedAt: new Date() })
        .where('id', 'in', this.pendingWaits(userId, leftSince).select('id'))
        .where('waitLiftedAt', 'is', null)
        .executeTakeFirstOrThrow();

      if (numUpdatedRows === 0n) {
        return false;
      }

      await transaction.insertInto('auditLog').values(audit).execute();
      return true;
    });
  }
}
