import { Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from 'src/schema/index.js';

@Injectable()
export class BillingAccountRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  getMembership(userId: string) {
    return this.db
      .selectFrom('billingAccountMembers')
      .innerJoin('billingAccounts', 'billingAccounts.id', 'billingAccountMembers.billingAccountId')
      .select(['billingAccounts.id', 'billingAccounts.ownerId'])
      .where('billingAccountMembers.userId', '=', userId)
      .executeTakeFirst();
  }

  getMembers(billingAccountId: string) {
    return this.db
      .selectFrom('billingAccountMembers')
      .innerJoin('users', 'users.id', 'billingAccountMembers.userId')
      .select(['users.id as userId', 'users.name', 'users.email', 'billingAccountMembers.joinedAt'])
      .where('billingAccountMembers.billingAccountId', '=', billingAccountId)
      .orderBy('billingAccountMembers.joinedAt', 'asc')
      .orderBy('users.id', 'asc')
      .execute();
  }

  getPendingInvites(billingAccountId: string) {
    return this.db
      .selectFrom('billingAccountInvites')
      .select(['id', 'email', 'createdAt', 'expiresAt'])
      .where('billingAccountId', '=', billingAccountId)
      .where('acceptedAt', 'is', null)
      .where('revokedAt', 'is', null)
      .where('expiresAt', '>', new Date())
      .orderBy('createdAt', 'asc')
      .execute();
  }
}
