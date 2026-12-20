import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { BillingStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { BillingEntitlementTable } from 'src/schema/tables/billingEntitlement.table.js';
import { EntitlementGrant } from 'src/utils/entitlement.js';

const activeSubscriberIds = (db: Kysely<DB>) =>
  db
    .selectFrom('billingSubscriptions')
    .innerJoin('billingCustomers', 'billingCustomers.id', 'billingSubscriptions.billingCustomerId')
    .select('billingCustomers.userId')
    .where('billingSubscriptions.status', '=', BillingStatus.Active)
    .where('billingSubscriptions.endedAt', 'is', null);

export const countEntitledUsers = async (db: Kysely<DB>, now: Date) => {
  const row = await db
    .selectFrom('users')
    .leftJoin('billingAccountMembers', 'billingAccountMembers.userId', 'users.id')
    .leftJoin('billingAccounts', 'billingAccounts.id', 'billingAccountMembers.billingAccountId')
    .innerJoin('users as payers', (join) =>
      join.onRef('payers.id', '=', sql<string>`coalesce("billingAccounts"."ownerId", "users"."id")`),
    )
    .innerJoin('billingEntitlements', (join) =>
      join.on((eb) =>
        eb.or([
          eb('billingEntitlements.userId', '=', eb.ref('payers.id')),
          eb('billingEntitlements.domain', '=', sql<string>`lower(split_part("payers"."email", '@', 2))`),
        ]),
      ),
    )
    .select((eb) => eb.fn.count<string>('users.id').distinct().as('count'))
    .where('billingEntitlements.createdAt', '<=', now)
    .where('billingEntitlements.revokedAt', 'is', null)
    .where((eb) =>
      eb.or([
        eb('billingEntitlements.requiresSubscription', '=', false),
        eb('payers.id', 'in', activeSubscriberIds(db)),
      ]),
    )
    .where((eb) => eb.or([eb('billingEntitlements.endsAt', 'is', null), eb('billingEntitlements.endsAt', '>', now)]))
    .executeTakeFirstOrThrow();

  return Number(row.count);
};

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
    return this.select()
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('storageOfferClaims')
              .select('storageOfferClaims.id')
              .whereRef('storageOfferClaims.entitlementId', '=', 'billingEntitlements.id'),
          ),
        ),
      )
      .orderBy('billingEntitlements.createdAt', 'desc')
      .execute();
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
      .leftJoin('storageOfferClaims', 'storageOfferClaims.entitlementId', 'billingEntitlements.id')
      .select([
        'storageOfferClaims.quotaHistory',
        'users.id as userId',
        'billingEntitlements.freeGigabytes',
        'billingEntitlements.requiresSubscription',
        'billingEntitlements.keepMinimum',
        'billingEntitlements.endsAt',
        'billingEntitlements.revokedAt',
        'billingEntitlements.createdAt',
      ])
      .execute();

    for (const { userId, quotaHistory, ...grant } of rows) {
      let createdAt = grant.createdAt;
      for (const period of quotaHistory?.periods ?? []) {
        const endsAt = new Date(period.until);
        grants.get(userId)?.push({ ...grant, createdAt, endsAt, freeGigabytes: period.freeGigabytes });
        createdAt = endsAt;
      }
      grants.get(userId)?.push({ ...grant, createdAt });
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
