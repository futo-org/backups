import { isoDatetimeToDate } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const FamilyMemberSchema = z
  .object({
    userId: z.string(),
    name: z.string(),
    email: z.string(),
    joinedAt: isoDatetimeToDate,
    isOwner: z.boolean(),
    billableBytes: z
      .number()
      .nullable()
      .describe('Billed bytes across the member’s connections; only the owner and the member themselves see it.'),
  })
  .meta({ id: 'FamilyMemberDto' });

const FamilyInviteSchema = z
  .object({
    id: z.string(),
    email: z.string(),
    createdAt: isoDatetimeToDate,
    expiresAt: isoDatetimeToDate,
    emailSent: z.boolean(),
  })
  .meta({ id: 'FamilyInviteDto' });

const FamilyResponseSchema = z
  .object({
    id: z.string(),
    isOwner: z.boolean(),
    canInvite: z.boolean().describe('The caller owns this family and has the families feature.'),
    members: z.array(FamilyMemberSchema),
    invites: z.array(FamilyInviteSchema).describe('Pending invites; empty unless the caller is the owner.'),
    totalBillableBytes: z.number().nullable().describe('Billed bytes across every member; owner only.'),
  })
  .meta({ id: 'FamilyResponseDto' });

const FamilyInviteCreateRequestSchema = z
  .object({ email: z.email().max(320) })
  .meta({ id: 'FamilyInviteCreateRequestDto' });

const FamilyInviteCreateResponseSchema = z
  .object({
    invite: FamilyInviteSchema,
    inviteUrl: z.string().describe('Single-use link to share; also emailed when email delivery is configured.'),
  })
  .meta({ id: 'FamilyInviteCreateResponseDto' });

const FamilyInvitePreviewSchema = z
  .object({
    ownerName: z.string(),
    expiresAt: isoDatetimeToDate,
  })
  .meta({ id: 'FamilyInvitePreviewDto' });

const FamilyJoinRequestSchema = z.object({ token: z.string().min(1).max(128) }).meta({ id: 'FamilyJoinRequestDto' });

export class FamilyMemberDto extends createZodDto(FamilyMemberSchema) {}
export class FamilyInviteDto extends createZodDto(FamilyInviteSchema) {}
export class FamilyResponseDto extends createZodDto(FamilyResponseSchema, { codec: true }) {}
export class FamilyInviteCreateRequestDto extends createZodDto(FamilyInviteCreateRequestSchema) {}
export class FamilyInviteCreateResponseDto extends createZodDto(FamilyInviteCreateResponseSchema, { codec: true }) {}
export class FamilyInvitePreviewDto extends createZodDto(FamilyInvitePreviewSchema, { codec: true }) {}
export class FamilyJoinRequestDto extends createZodDto(FamilyJoinRequestSchema) {}
