import { isStorageUpgrade } from '@common/server';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Kysely, type Selectable, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { StorageOfferCreateDto, StorageOfferMemberDto, StorageOfferUpdateDto } from 'src/dto/storageOffer.dto.js';
import { DB } from 'src/schema/index.js';
import { StorageOfferTable } from 'src/schema/tables/storageOffer.table.js';

export type Offer = Selectable<StorageOfferTable>;
export const revision = (offer: Pick<Offer, 'editHistory'>) => (offer.editHistory?.entries.length ?? 0) + 1;

const normalize = (dto: StorageOfferCreateDto) => ({
  ...dto,
  roleIds: [...new Set(dto.roleIds)],
  discordUserIds: [...new Set(dto.discordUserIds)],
});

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
        ...normalize(dto),
        createdBy,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  update(id: string, changedBy: string, dto: StorageOfferUpdateDto) {
    const { expectedRevision, expectedClaimCount, upgradeCount, ...fields } = dto;
    const next = normalize(fields);
    return this.db.transaction().execute(async (db) => {
      const current = await db
        .selectFrom('storageOffers')
        .selectAll()
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!current) {
        throw new NotFoundException('Storage offer not found');
      }
      if (revision(current) !== expectedRevision) {
        throw new ConflictException('Offer changed. Reload and review the latest terms.');
      }
      const changedFields = (Object.keys(next) as (keyof StorageOfferCreateDto)[]).filter(
        (key) => JSON.stringify(current[key]) !== JSON.stringify(next[key]),
      );
      if (changedFields.length === 0) {
        throw new BadRequestException('No changes to save');
      }
      const { count } = await db
        .selectFrom('storageOfferClaims')
        .where('offerId', '=', id)
        .select((eb) => eb.fn.countAll<string>().as('count'))
        .executeTakeFirstOrThrow();
      if (Number(count) !== expectedClaimCount) {
        throw new ConflictException('Claim count changed. Review the offer again.');
      }
      if (upgradeCount && !isStorageUpgrade(current, next)) {
        throw new BadRequestException(
          'Existing grants can only receive an increase or extension with the same subscription terms',
        );
      }
      const grants = upgradeCount
        ? await db
            .selectFrom('storageOfferClaims as claim')
            .innerJoin('billingEntitlements as grant', 'grant.id', 'claim.entitlementId')
            .select([
              'grant.id',
              'grant.freeGigabytes',
              'grant.endsAt',
              'grant.requiresSubscription',
              'grant.keepMinimum',
            ])
            .where('claim.offerId', '=', id)
            .whereRef('grant.userId', '=', 'claim.userId')
            .where('grant.revokedAt', 'is', null)
            .orderBy('grant.id')
            .forUpdate()
            .execute()
        : [];
      const now = new Date();
      if (!isOpen(current, now)) {
        throw new ConflictException('This offer is no longer open');
      }
      if (next.endsAt && next.endsAt <= now) {
        throw new BadRequestException('Choose an end date in the future');
      }
      const ids = grants.filter((g) => (!g.endsAt || g.endsAt > now) && isStorageUpgrade(g, next)).map((g) => g.id);
      if (ids.length !== upgradeCount) {
        throw new ConflictException('Eligible grants changed. Review the offer again.');
      }
      if (ids.length > 0) {
        await this.upgradeGrants(db, ids, next, id, expectedRevision, changedBy, now);
      }
      if (current.emailTemplate && current.emailTemplate !== next.emailTemplate) {
        await db
          .updateTable('storageOfferClaims')
          .set({ emailTemplate: current.emailTemplate })
          .where('offerId', '=', id)
          .where('emailDueAt', 'is not', null)
          .where('emailTemplate', 'is', null)
          .execute();
      }
      const edit = {
        changedBy,
        changedAt: now.toISOString(),
        upgraded: ids.length,
        changedFields,
        name: current.name,
        freeGigabytes: current.freeGigabytes,
        requiresSubscription: current.requiresSubscription,
        keepMinimum: current.keepMinimum,
        endsAt: current.endsAt?.toISOString() ?? null,
      };
      const offer = await db
        .updateTable('storageOffers')
        .set({ ...next, editHistory: { entries: [...(current.editHistory?.entries ?? []), edit] } })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return { ...offer, claimCount: Number(count) };
    });
  }

  private async upgradeGrants(
    db: Kysely<DB>,
    ids: string[],
    next: StorageOfferCreateDto,
    offerId: string,
    version: number,
    changedBy: string,
    now: Date,
  ) {
    await sql`INSERT INTO "storageOfferGrantHistory" ("claimId", "entitlementId", "revision")
      SELECT id, "entitlementId", ${version} FROM "storageOfferClaims"
      WHERE "offerId" = ${offerId} AND "entitlementId" = ANY(${ids}::uuid[])`.execute(db);

    const replacements = await sql`
      WITH ended AS (
        UPDATE "billingEntitlements"
        SET "revokedAt" = ${now}, "revokedBy" = ${changedBy}
        WHERE id = ANY(${ids}::uuid[]) AND "revokedAt" IS NULL
        RETURNING "userId", "requiresSubscription", "keepMinimum"
      ), grants AS (
        INSERT INTO "billingEntitlements"
          ("userId", "freeGigabytes", "requiresSubscription", "keepMinimum", "endsAt", reason, "createdAt", "createdBy")
        SELECT "userId", ${next.freeGigabytes}, "requiresSubscription", "keepMinimum", ${next.endsAt},
          ${`Discord offer: ${next.name}`}, ${now}, ${changedBy}
        FROM ended
        RETURNING id, "userId"
      )
      UPDATE "storageOfferClaims" AS claim SET "entitlementId" = grants.id
      FROM grants WHERE claim."userId" = grants."userId" AND claim."offerId" = ${offerId}
        AND claim."entitlementId" = ANY(${ids}::uuid[])
      RETURNING claim.id
    `.execute(db);
    if (replacements.rows.length !== ids.length) {
      throw new ConflictException('Eligible grants changed. Review the offer again.');
    }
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
        'billingEntitlements.freeGigabytes',
        'billingEntitlements.requiresSubscription',
        'billingEntitlements.keepMinimum',
        'billingEntitlements.endsAt',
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
      .select(['users.id as userId', 'users.email', 'users.disabled'])
      .select((eb) => eb.fn.coalesce('claim.emailTemplate', 'offer.emailTemplate').as('emailTemplate'))
      .select((eb) =>
        eb.fn
          .coalesce(
            eb
              .selectFrom('storageOfferGrantHistory as previous')
              .select('previous.entitlementId')
              .whereRef('previous.claimId', '=', 'claim.id')
              .orderBy('previous.revision')
              .limit(1),
            'grant.id',
          )
          .as('id'),
      )
      .select(['grant.freeGigabytes', 'grant.requiresSubscription', 'grant.keepMinimum', 'grant.endsAt'])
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

  claim(id: string, member: StorageOfferMemberDto, expectedUserId: string, expectedRevision = 1) {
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
      if (revision(offer) !== expectedRevision) {
        return { status: 'offer_changed' } as const;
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
          emailTemplate: offer.emailTemplate,
          emailDueAt: offer.emailTemplate ? createdAt : null,
        })
        .execute();
      return { status: 'claimed', entitlementId: entitlement.id } as const;
    });
  }
}
