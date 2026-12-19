import { Injectable } from '@nestjs/common';
import { Kysely, type Selectable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { StorageOfferCreateDto, StorageOfferMemberDto } from 'src/dto/storageOffer.dto.js';
import { DB } from 'src/schema/index.js';
import { StorageOfferTable } from 'src/schema/tables/storageOffer.table.js';

type Offer = Selectable<StorageOfferTable>;
type LinkedUser = { id: string; email: string; disabled: boolean };
type Preview =
  | {
      status:
        'closed' | 'link_changed' | 'ineligible' | 'already_claimed' | 'already_granted' | 'link_required' | 'disabled';
    }
  | { status: 'available'; user: LinkedUser; offer: Offer };

export const isOpen = (offer: Offer | undefined, now: Date): offer is Offer =>
  !!offer && !offer.closedAt && (!offer.endsAt || offer.endsAt > now);

@Injectable()
export class StorageOfferRepository {
  constructor(@InjectKysely() private readonly db: Kysely<DB>) {}

  create(createdBy: string, dto: StorageOfferCreateDto) {
    return this.db
      .insertInto('storageOffers')
      .values({
        ...dto,
        createdBy,
        roleIds: [...new Set(dto.roleIds)],
        discordUserIds: [...new Set(dto.discordUserIds)],
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  list() {
    return this.db
      .selectFrom('storageOffers')
      .leftJoin('storageOfferClaims', 'storageOfferClaims.offerId', 'storageOffers.id')
      .selectAll('storageOffers')
      .select((eb) => eb.fn.count<string>('storageOfferClaims.id').as('claimCount'))
      .groupBy('storageOffers.id')
      .orderBy('storageOffers.createdAt', 'desc')
      .execute();
  }

  get(id: string) {
    return this.db.selectFrom('storageOffers').selectAll().where('id', '=', id).executeTakeFirst();
  }

  close(closedBy: string, id: string) {
    return this.db
      .updateTable('storageOffers')
      .set({ closedAt: new Date(), closedBy })
      .where('id', '=', id)
      .where('closedAt', 'is', null)
      .returning('id')
      .executeTakeFirst();
  }

  claims(id: string) {
    return this.db
      .selectFrom('storageOfferClaims')
      .leftJoin('billingEntitlements', 'billingEntitlements.id', 'storageOfferClaims.entitlementId')
      .leftJoin('users', 'users.id', 'storageOfferClaims.userId')
      .select([
        'storageOfferClaims.entitlementId',
        'storageOfferClaims.userId',
        'users.email',
        'storageOfferClaims.discordUserId',
        'storageOfferClaims.claimedAt',
        'billingEntitlements.revokedAt',
      ])
      .where('storageOfferClaims.offerId', '=', id)
      .orderBy('storageOfferClaims.claimedAt', 'desc')
      .execute();
  }

  dueEmails(now: Date) {
    return this.db
      .selectFrom('storageOfferClaims')
      .select(['id', 'emailAttempts'])
      .where('emailDueAt', '<=', now)
      .orderBy('emailDueAt')
      .limit(50)
      .execute();
  }

  emailRecipient(id: string, now: Date) {
    return this.db
      .selectFrom('storageOfferClaims as claim')
      .innerJoin('storageOffers as offer', 'offer.id', 'claim.offerId')
      .innerJoin('billingEntitlements as grant', 'grant.id', 'claim.entitlementId')
      .innerJoin('users', 'users.id', 'grant.userId')
      .select(['users.id as userId', 'users.email', 'users.disabled', 'offer.emailTemplate'])
      .select(['grant.id', 'grant.freeGigabytes', 'grant.requiresSubscription', 'grant.keepMinimum', 'grant.endsAt'])
      .where('claim.id', '=', id)
      .where('grant.revokedAt', 'is', null)
      .where((eb) => eb.or([eb('grant.endsAt', 'is', null), eb('grant.endsAt', '>', now)]))
      .executeTakeFirst();
  }

  recordEmailAttempt(id: string, nextAttempt: Date | null) {
    return this.db
      .updateTable('storageOfferClaims')
      .set((eb) => ({ emailDueAt: nextAttempt, emailAttempts: eb('emailAttempts', '+', 1) }))
      .where('id', '=', id)
      .execute();
  }

  async preview(id: string, member: StorageOfferMemberDto, db = this.db, expectedUserId?: string): Promise<Preview> {
    const query = db.selectFrom('storageOffers').selectAll().where('id', '=', id);
    const offer = await (db.isTransaction ? query.forUpdate() : query).executeTakeFirst();
    if (!isOpen(offer, new Date())) {
      return { status: 'closed' };
    }
    const { discordUserId, roleIds } = member;
    if (!offer.discordUserIds.includes(discordUserId) && !roleIds.some((role) => offer.roleIds.includes(role))) {
      return { status: 'ineligible' };
    }
    const link = db
      .selectFrom('discordLinks')
      .innerJoin('users', 'users.id', 'discordLinks.userId')
      .select(['users.id', 'users.email', 'users.disabled'])
      .where('discordLinks.discordUserId', '=', discordUserId);
    const user = await (db.isTransaction ? link.forShare() : link).executeTakeFirst();
    if (user && expectedUserId && user.id !== expectedUserId) {
      return { status: 'link_changed' };
    }
    const claimed = await db
      .selectFrom('storageOfferClaims')
      .leftJoin('billingEntitlements as grant', 'grant.id', 'storageOfferClaims.entitlementId')
      .select(['storageOfferClaims.discordUserId', 'grant.userId', 'grant.revokedAt'])
      .where('offerId', '=', id)
      .where((eb) =>
        user
          ? eb.or([eb('discordUserId', '=', discordUserId), eb('storageOfferClaims.userId', '=', user.id)])
          : eb('discordUserId', '=', discordUserId),
      )
      .executeTakeFirst();
    if (claimed) {
      const sameGrant =
        user && claimed.userId === user.id && claimed.discordUserId === discordUserId && !claimed.revokedAt;
      return { status: sameGrant ? 'already_granted' : 'already_claimed' };
    }
    if (!user) {
      return { status: 'link_required' };
    }
    if (user.disabled) {
      return { status: 'disabled' };
    }
    return { status: 'available', offer, user };
  }

  claim(id: string, member: StorageOfferMemberDto, expectedUserId: string) {
    return this.db.transaction().execute(async (db) => {
      const preview = await this.preview(id, member, db, expectedUserId);
      if (preview.status !== 'available') {
        return preview;
      }
      const { user, offer } = preview;
      const createdAt = new Date();
      if (!isOpen(offer, createdAt)) {
        return { status: 'closed' } as const;
      }
      const entitlement = await db
        .insertInto('billingEntitlements')
        .values({
          userId: user.id,
          freeGigabytes: offer.freeGigabytes,
          requiresSubscription: offer.requiresSubscription,
          keepMinimum: offer.keepMinimum,
          endsAt: offer.endsAt,
          reason: `Discord offer: ${offer.name}`,
          createdBy: offer.createdBy,
          createdAt,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('storageOfferClaims')
        .values({
          offerId: offer.id,
          discordUserId: member.discordUserId,
          userId: user.id,
          entitlementId: entitlement.id,
          claimedAt: createdAt,
          emailDueAt: offer.emailTemplate ? createdAt : null,
        })
        .execute();
      return { status: 'claimed', entitlementId: entitlement.id } as const;
    });
  }
}
