import { isoDatetimeToDate } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { StaffReasonSchema } from 'src/dto/admin/billing.dto.js';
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
    family: FamilyAdminSchema.nullable().describe('Null when the user has no billing account membership'),
    rejoinAvailableAt: isoDatetimeToDate.nullable(),
  })
  .meta({ id: 'UserFamilyResponseDto' });

export class FamilyAdminDto extends createZodDto(FamilyAdminSchema) {}
const UserFamilyLiftWaitRequestSchema = z
  .object({ reason: StaffReasonSchema })
  .meta({ id: 'UserFamilyLiftWaitRequestDto' });

export class UserFamilyLiftWaitRequestDto extends createZodDto(UserFamilyLiftWaitRequestSchema) {}
export class UserFamilyResponseDto extends createZodDto(UserFamilyResponseSchema) {}
