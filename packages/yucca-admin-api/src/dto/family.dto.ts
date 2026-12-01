import { isoDatetimeToDate } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const FamilyMemberAdminSchema = z
  .object({
    userId: z.string(),
    name: z.string(),
    email: z.string(),
    joinedAt: isoDatetimeToDate,
    isOwner: z.boolean(),
  })
  .meta({ id: 'FamilyMemberAdminDto' });

const FamilyInviteAdminSchema = z
  .object({
    id: z.string(),
    email: z.string(),
    createdAt: isoDatetimeToDate,
    expiresAt: isoDatetimeToDate,
  })
  .meta({ id: 'FamilyInviteAdminDto' });

const FamilyAdminSchema = z
  .object({
    id: z.string().describe('Billing account id'),
    ownerId: z.string(),
    members: z.array(FamilyMemberAdminSchema),
    invites: z.array(FamilyInviteAdminSchema),
  })
  .meta({ id: 'FamilyAdminDto' });

const UserFamilyResponseSchema = z
  .object({
    family: FamilyAdminSchema.nullable().describe('Null until the user first signs in after billing accounts shipped'),
  })
  .meta({ id: 'UserFamilyResponseDto' });

export class FamilyAdminDto extends createZodDto(FamilyAdminSchema) {}
export class UserFamilyResponseDto extends createZodDto(UserFamilyResponseSchema) {}
