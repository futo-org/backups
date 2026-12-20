import { isoDatetimeToDate, storageGrantTemplates } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { FreeGigabytesSchema } from 'src/dto/admin/billing.dto.js';
import { z } from 'zod';

const discordId = z.string().regex(/^[1-9]\d{16,19}$/);
const fields = {
  isCredit: z.boolean().optional(),
  creditExpiresAt: isoDatetimeToDate.nullable().optional(),
  name: z.string().trim().min(1).max(100),
  freeGigabytes: FreeGigabytesSchema,
  requiresSubscription: z.boolean(),
  keepMinimum: z.boolean(),
  endsAt: isoDatetimeToDate.nullable(),
  roleIds: z.array(discordId).max(250),
  discordUserIds: z.array(discordId).max(1000),
  emailTemplate: z.enum(storageGrantTemplates).nullable(),
};

const create = z
  .strictObject(fields)
  .refine((o) => o.roleIds.length + o.discordUserIds.length > 0, 'Choose at least one Discord role or user')
  .refine((o) => !o.keepMinimum || o.requiresSubscription, 'Keeping the base price requires a subscription')
  .refine(
    (o) => (o.isCredit ? !o.requiresSubscription && !o.keepMinimum : !o.creditExpiresAt),
    'Choose credit terms or a recurring allowance',
  )
  .refine(
    (o) => !o.isCredit || !o.endsAt || !o.creditExpiresAt || o.endsAt <= o.creditExpiresAt,
    'Credits must last until the offer closes',
  )
  .meta({ id: 'StorageOfferCreateDto' });

const offer = z
  .object({
    ...fields,
    id: z.uuid(),
    createdAt: isoDatetimeToDate,
    createdBy: z.string(),
    closedAt: isoDatetimeToDate.nullable(),
    closedBy: z.string().nullable(),
    revision: z.int().positive(),
    claimCount: z.number(),
  })
  .meta({ id: 'StorageOfferDto' });

const claims = z
  .object({
    history: z.array(
      z.object({
        isCredit: z.boolean().optional(),
        creditExpiresAt: z.string().nullable().optional(),
        changedBy: z.string(),
        changedAt: z.string(),
        upgraded: z.number(),
        changedFields: z.array(z.string()),
        name: z.string(),
        freeGigabytes: FreeGigabytesSchema,
        requiresSubscription: z.boolean(),
        keepMinimum: z.boolean(),
        endsAt: z.string().nullable(),
      }),
    ),
    claims: z.array(
      z.object({
        creditId: z.uuid().nullable(),
        entitlementId: z.uuid().nullable(),
        userId: z.uuid().nullable(),
        email: z.string().nullable(),
        discordUserId: discordId,
        claimedAt: isoDatetimeToDate,
        freeGigabytes: FreeGigabytesSchema.nullable(),
        requiresSubscription: z.boolean().nullable(),
        keepMinimum: z.boolean().nullable(),
        endsAt: isoDatetimeToDate.nullable(),
        revokedAt: isoDatetimeToDate.nullable(),
        storedBytes: z.number().nullable(),
      }),
    ),
  })
  .meta({ id: 'StorageOfferClaimsDto' });

const member = z.strictObject({ discordUserId: discordId, roleIds: z.array(discordId).max(250) });

export class StorageOfferCreateDto extends createZodDto(create) {}
export class StorageOfferUpdateDto extends createZodDto(
  create
    .safeExtend({
      expectedRevision: z.int().positive(),
      expectedClaimCount: z.int().nonnegative(),
      upgradeCount: z.int().nonnegative(),
    })
    .meta({ id: 'StorageOfferUpdateDto' }),
) {}
export class StorageOfferDto extends createZodDto(offer) {}
export class StorageOfferListDto extends createZodDto(
  z.object({ offers: z.array(offer) }).meta({ id: 'StorageOfferListDto' }),
) {}
export class StorageOfferClaimsDto extends createZodDto(claims) {}
export class StorageOfferMemberDto extends createZodDto(member) {}
export class StorageOfferClaimDto extends createZodDto(
  member.extend({ expectedUserId: z.uuid(), expectedRevision: z.int().positive().optional() }),
) {}
