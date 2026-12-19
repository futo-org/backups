import { Injectable } from '@nestjs/common';
import { Kysely, type Selectable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { StorageOfferCreateDto, StorageOfferMemberDto } from 'src/dto/storageOffer.dto.js';
import { DB } from 'src/schema/index.js';
import { StorageOfferTable } from 'src/schema/tables/storageOffer.table.js';

type Offer = Selectable<StorageOfferTable>;
type LinkedUser = { id: string; email: string; disabled: boolean };
type Preview =
  | { status: 'closed' | 'ineligible' | 'already_claimed' | 'link_required' | 'disabled' }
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
      .select((eb) => eb.fn.count<string>('storageOfferClaims.entitlementId').as('claimCount'))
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
      .innerJoin('billingEntitlements', 'billingEntitlements.id', 'storageOfferClaims.entitlementId')
      .innerJoin('users', 'users.id', 'storageOfferClaims.userId')
      .select([
        'storageOfferClaims.entitlementId',
        'storageOfferClaims.userId',
        'users.email',
        'storageOfferClaims.discordUserId',
        'billingEntitlements.createdAt as claimedAt',
        'billingEntitlements.revokedAt',
      ])
      .where('storageOfferClaims.offerId', '=', id)
      .orderBy('billingEntitlements.createdAt', 'desc')
      .execute();
  }

  async preview(id: string, member: StorageOfferMemberDto, db = this.db): Promise<Preview> {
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
    const claimed = await db
      .selectFrom('storageOfferClaims')
      .select('entitlementId')
      .where('offerId', '=', id)
      .where((eb) =>
        user
          ? eb.or([eb('discordUserId', '=', discordUserId), eb('userId', '=', user.id)])
          : eb('discordUserId', '=', discordUserId),
      )
      .executeTakeFirst();
    if (claimed) {
      return { status: 'already_claimed' };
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
      const preview = await this.preview(id, member, db);
      if (preview.status !== 'available') {
        return preview;
      }
      const { user, offer } = preview;
      if (user.id !== expectedUserId) {
        return { status: 'link_changed' } as const;
      }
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
        .returningAll()
        .executeTakeFirstOrThrow();
      await db
        .insertInto('storageOfferClaims')
        .values({
          offerId: offer.id,
          discordUserId: member.discordUserId,
          userId: user.id,
          entitlementId: entitlement.id,
        })
        .execute();
      return { status: 'claimed', user, entitlement, emailTemplate: offer.emailTemplate } as const;
    });
  }
}
