import { isoDatetimeToDate, singleLineText } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { StaffReasonSchema } from 'src/dto/admin/billing.dto.js';
import { CursorPaginationSchema, SortOrderSchema } from 'src/dto/pagination.dto.js';
import { z } from 'zod';

const UserSchema = z
  .object({
    id: z.string(),
    sub: z.string(),
    name: z.string(),
    email: z.string(),
    disabled: z.boolean(),
    createdAt: isoDatetimeToDate,
    deletionRequestedAt: isoDatetimeToDate
      .nullable()
      .describe('Set once staff asked to delete the account and its data'),
  })
  .meta({ id: 'UserDto' });

const UserListQuerySchema = z
  .object({
    ...CursorPaginationSchema.shape,
    q: singleLineText.max(200).optional().describe('Matches email or name (substring) or sub (exact)'),
    sort: z.enum(['createdAt', 'email']).optional().meta({ id: 'UserSortField', default: 'createdAt' }),
    order: SortOrderSchema.optional().meta({ default: 'desc' }),
  })
  .meta({ id: 'UserListQueryDto' });

const UserListResponseSchema = z
  .object({
    items: z.array(UserSchema),
    nextCursor: z.string().nullable(),
  })
  .meta({ id: 'UserListResponseDto' });

const UserDiscordLinkSchema = z
  .object({
    discordUserId: z.string(),
    discordUsername: z.string(),
    createdAt: isoDatetimeToDate,
  })
  .meta({ id: 'UserDiscordLinkDto' });

const UserGetResponseSchema = z
  .object({
    user: UserSchema,
    discordLink: UserDiscordLinkSchema.nullable(),
  })
  .meta({ id: 'UserGetResponseDto' });

const UserDiscordLinkRequestSchema = z
  .object({
    discordUserId: z.string().max(64),
    discordUsername: singleLineText.max(120).optional(),
  })
  .meta({ id: 'UserDiscordLinkRequestDto' });

const UserUpdateRequestSchema = z.object({ disabled: z.boolean().optional() }).meta({ id: 'UserUpdateRequestDto' });

const UserAccountDeletionRequestSchema = z
  .object({
    reason: StaffReasonSchema,
    deleteFromAuthProvider: z.boolean().describe('Also delete the account at the identity provider (Clerk)'),
  })
  .meta({ id: 'UserAccountDeletionRequestDto' });

const UserUpdateResponseSchema = z.object({ user: UserSchema }).meta({ id: 'UserUpdateResponseDto' });

export class UserDto extends createZodDto(UserSchema) {}
export class UserListQueryDto extends createZodDto(UserListQuerySchema) {}
export class UserListResponseDto extends createZodDto(UserListResponseSchema) {}
export class UserDiscordLinkDto extends createZodDto(UserDiscordLinkSchema) {}
export class UserGetResponseDto extends createZodDto(UserGetResponseSchema) {}
export class UserDiscordLinkRequestDto extends createZodDto(UserDiscordLinkRequestSchema) {}
export class UserUpdateRequestDto extends createZodDto(UserUpdateRequestSchema) {}
export class UserAccountDeletionRequestDto extends createZodDto(UserAccountDeletionRequestSchema) {}
export class UserUpdateResponseDto extends createZodDto(UserUpdateResponseSchema) {}
