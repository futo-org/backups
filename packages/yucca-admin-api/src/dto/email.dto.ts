import { ConnectionTypes, isoDatetimeToDate } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { CursorPaginationSchema } from 'src/dto/pagination.dto.js';
import { z } from 'zod';

const EmailContentShape = {
  subject: z.string().trim().min(1).max(200),
  markdown: z.string().max(100_000),
  preview: z.string().max(200).optional().describe('Inbox preview line; defaults to the subject'),
};

const EmailAudienceSchema = z
  .object({
    allUsers: z.boolean().default(false).describe('Every account'),
    includeDisabled: z
      .boolean()
      .default(false)
      .describe('Include disabled accounts in the user segments (explicit userIds are always included)'),
    userIds: z.array(z.uuid()).max(10_000).default([]),
    emails: z.array(z.email()).max(10_000).default([]).describe('Arbitrary addresses, with or without an account'),
    featureFlags: z.array(z.string()).max(50).default([]).describe('Users whose resolved flag is on'),
    connectionTypes: z.array(z.enum(ConnectionTypes)).max(10).default([]).describe('Users with a connection of type'),
    allowlistPending: z.boolean().default(false).describe('Allowlist entries with an email that have not signed up'),
  })
  .meta({ id: 'EmailAudienceDto' });

const EmailRecipientSchema = z
  .object({
    email: z.string(),
    name: z.string(),
    userId: z.string().nullable(),
  })
  .meta({ id: 'EmailRecipientDto' });

const EmailAudienceRequestSchema = z.object({ audience: EmailAudienceSchema }).meta({ id: 'EmailAudienceRequestDto' });

const EmailAudienceResponseSchema = z
  .object({
    count: z.number(),
    sample: z.array(EmailRecipientSchema).describe('First recipients, sorted by email'),
  })
  .meta({ id: 'EmailAudienceResponseDto' });

const EmailPreviewRequestSchema = z
  .object({
    ...EmailContentShape,
    recipient: EmailRecipientSchema.pick({ email: true, name: true }).optional(),
  })
  .meta({ id: 'EmailPreviewRequestDto' });

const EmailPreviewResponseSchema = z
  .object({
    subject: z.string(),
    html: z.string(),
    text: z.string(),
  })
  .meta({ id: 'EmailPreviewResponseDto' });

const EmailTestRequestSchema = z
  .object({ ...EmailContentShape, to: z.email(), name: z.string().max(200).optional() })
  .meta({ id: 'EmailTestRequestDto' });

const EmailCampaignCreateRequestSchema = z
  .object({
    ...EmailContentShape,
    audience: EmailAudienceSchema,
    expectedRecipientCount: z
      .int()
      .min(1)
      .describe('Recipient count the sender confirmed; the send is refused if the audience resolved differently'),
  })
  .meta({ id: 'EmailCampaignCreateRequestDto' });

const EmailCampaignSchema = z
  .object({
    id: z.string(),
    subject: z.string(),
    markdown: z.string(),
    preview: z.string().nullable(),
    audience: z.object({ ...EmailAudienceSchema.shape, connectionTypes: z.array(z.string()) }),
    createdBy: z.string(),
    recipientCount: z.number(),
    pendingCount: z.number(),
    sentCount: z.number(),
    failedCount: z.number(),
    status: z
      .enum(['sending', 'interrupted', 'sent', 'partial'])
      .describe('interrupted: the process stopped mid-send; retry resumes the pending recipients'),
    createdAt: isoDatetimeToDate,
    completedAt: isoDatetimeToDate.nullable(),
  })
  .meta({ id: 'EmailCampaignDto' });

const EmailCampaignResponseSchema = z
  .object({ campaign: EmailCampaignSchema })
  .meta({ id: 'EmailCampaignResponseDto' });

const EmailCampaignListQuerySchema = z.object(CursorPaginationSchema.shape).meta({ id: 'EmailCampaignListQueryDto' });

const EmailCampaignListResponseSchema = z
  .object({ items: z.array(EmailCampaignSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'EmailCampaignListResponseDto' });

const EmailRecipientStatusSchema = z.enum(['pending', 'sent', 'failed']);

const EmailCampaignRecipientSchema = z
  .object({
    id: z.string(),
    email: z.string(),
    name: z.string(),
    userId: z.string().nullable(),
    status: EmailRecipientStatusSchema,
    error: z.string().nullable(),
    sentAt: isoDatetimeToDate.nullable(),
  })
  .meta({ id: 'EmailCampaignRecipientDto' });

const EmailCampaignRecipientListQuerySchema = z
  .object({ ...CursorPaginationSchema.shape, status: EmailRecipientStatusSchema.optional() })
  .meta({ id: 'EmailCampaignRecipientListQueryDto' });

const EmailCampaignRecipientListResponseSchema = z
  .object({ items: z.array(EmailCampaignRecipientSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'EmailCampaignRecipientListResponseDto' });

export type EmailAudience = z.infer<typeof EmailAudienceSchema>;
export type EmailRecipient = z.infer<typeof EmailRecipientSchema>;
export type EmailCampaignStatus = z.infer<typeof EmailCampaignSchema>['status'];

export class EmailAudienceRequestDto extends createZodDto(EmailAudienceRequestSchema) {}
export class EmailAudienceResponseDto extends createZodDto(EmailAudienceResponseSchema) {}
export class EmailPreviewRequestDto extends createZodDto(EmailPreviewRequestSchema) {}
export class EmailPreviewResponseDto extends createZodDto(EmailPreviewResponseSchema) {}
export class EmailTestRequestDto extends createZodDto(EmailTestRequestSchema) {}
export class EmailCampaignCreateRequestDto extends createZodDto(EmailCampaignCreateRequestSchema) {}
export class EmailCampaignDto extends createZodDto(EmailCampaignSchema) {}
export class EmailCampaignResponseDto extends createZodDto(EmailCampaignResponseSchema) {}
export class EmailCampaignListQueryDto extends createZodDto(EmailCampaignListQuerySchema) {}
export class EmailCampaignListResponseDto extends createZodDto(EmailCampaignListResponseSchema) {}
export class EmailCampaignRecipientListQueryDto extends createZodDto(EmailCampaignRecipientListQuerySchema) {}
export class EmailCampaignRecipientListResponseDto extends createZodDto(EmailCampaignRecipientListResponseSchema) {}
