import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from 'src/schema/index.js';
import { BillingEntitlementTable } from 'src/schema/tables/billingEntitlement.table.js';
import { EntitlementGrant } from 'src/utils/entitlement.js';

@Injectable()
export class BillingEntitlementRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  create(entitlement: Insertable<BillingEntitlementTable>) {
    return this.db.insertInto('billingEntitlements').values(entitlement).returningAll().executeTakeFirstOrThrow();
  }

  revoke(id: string, revokedBy: string) {
    return this.db
      .updateTable('billingEntitlements')
      .set({ revokedAt: new Date(), revokedBy })
      .where('id', '=', id)
      .where('revokedAt', 'is', null)
      .returningAll()
      .executeTakeFirst();
  }

  get(id: string) {
    return this.select().where('billingEntitlements.id', '=', id).executeTakeFirst();
  }

  list() {
    return this.select().orderBy('billingEntitlements.createdAt', 'desc').limit(1000).execute();
  }

  getForUser(userId: string) {
    return this.forUsers([userId])
      .selectAll('billingEntitlements')
      .select((eb) =>
        eb
          .case()
          .when('billingEntitlements.userId', 'is', null)
          .then(null)
          .else(eb.ref('users.email'))
          .end()
          .as('email'),
      )
      .orderBy('billingEntitlements.createdAt', 'desc')
      .execute();
  }

  async getGrants(userIds: string[]): Promise<Map<string, EntitlementGrant[]>> {
    const grants = new Map<string, EntitlementGrant[]>(userIds.map((userId) => [userId, []]));

    if (userIds.length === 0) {
      return grants;
    }

    const rows = await this.forUsers([...new Set(userIds)])
      .select([
        'users.id as userId',
        'billingEntitlements.endsAt',
        'billingEntitlements.revokedAt',
        'billingEntitlements.createdAt',
      ])
      .execute();

    for (const { userId, ...grant } of rows) {
      grants.get(userId)?.push(grant);
    }

    return grants;
  }

  private select() {
    return this.db
      .selectFrom('billingEntitlements')
      .leftJoin('users', 'users.id', 'billingEntitlements.userId')
      .selectAll('billingEntitlements')
      .select('users.email');
  }

  private forUsers(userIds: string[]) {
    return this.db
      .selectFrom('users')
      .innerJoin('billingEntitlements', (join) =>
        join.on((eb) =>
          eb.or([
            eb('billingEntitlements.userId', '=', eb.ref('users.id')),
            eb('billingEntitlements.domain', '=', sql<string>`lower(split_part("users"."email", '@', 2))`),
          ]),
        ),
      )
      .where('users.id', 'in', userIds);
  }
}
