import { ConnectionTypes, isoDatetimeToDate, singleLineText } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { CursorPaginationSchema } from 'src/dto/admin/pagination.dto.js';
import { z } from 'zod';

const EmailCategorySchema = z
  .enum(['transactional', 'marketing'])
  .describe(
    'transactional: account and service notices, sent to everyone selected. marketing: news and announcements, ' +
      'skips unsubscribed addresses and carries an unsubscribe link and List-Unsubscribe headers',
  )
  .meta({ id: 'EmailCategory' });

const EmailContentShape = {
  subject: singleLineText.min(1).max(200),
  markdown: z.string().max(100_000),
  preview: singleLineText.max(200).optional().describe('Inbox preview line; defaults to the subject'),
  category: EmailCategorySchema.default('transactional'),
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
    inviteCode: z.string().nullable().describe('Unused allowlist invite code for this address, if any'),
  })
  .meta({ id: 'EmailRecipientDto' });

const EmailAudienceRequestSchema = z
  .object({ audience: EmailAudienceSchema, category: EmailCategorySchema.default('transactional') })
  .meta({ id: 'EmailAudienceRequestDto' });

const EmailAudienceResponseSchema = z
  .object({
    count: z.number().describe('Recipients after suppressions'),
    suppressedCount: z.number().describe('Addresses left out because they unsubscribed, complained or bounced'),
    withoutInviteCount: z
      .number()
      .describe('Recipients with no unused allowlist invite; {{inviteCode}}/{{inviteUrl}} would be empty for them'),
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
  .object({ ...EmailContentShape, to: z.email(), name: singleLineText.max(200).optional() })
  .meta({ id: 'EmailTestRequestDto' });

const SendShape = {
  expectedRecipientCount: z
    .int()
    .min(1)
    .describe('Recipient count the sender confirmed; the send is refused if the audience resolved differently'),
  scheduledAt: isoDatetimeToDate
    .optional()
    .describe('Send at this time instead of now; recipients are fixed when scheduling'),
};

const EmailCampaignCreateRequestSchema = z
  .object({
    ...EmailContentShape,
    markdown: z
      .string()
      .max(100_000)
      .refine((value) => value.trim().length > 0, 'The message is empty'),
    category: EmailCategorySchema,
    audience: EmailAudienceSchema,
    ...SendShape,
  })
  .meta({ id: 'EmailCampaignCreateRequestDto' });

const EmailDraftRequestSchema = z
  .object({
    subject: singleLineText.max(200).default(''),
    markdown: z.string().max(100_000).default(''),
    preview: singleLineText.max(200).optional(),
    category: EmailCategorySchema.nullable().default(null),
    audience: EmailAudienceSchema,
  })
  .meta({ id: 'EmailDraftRequestDto' });

const EmailCampaignSendRequestSchema = z.object(SendShape).meta({ id: 'EmailCampaignSendRequestDto' });

const EmailCampaignSchema = z
  .object({
    id: z.string(),
    category: EmailCategorySchema.nullable(),
    subject: z.string(),
    markdown: z.string(),
    preview: z.string().nullable(),
    audience: z.object({ ...EmailAudienceSchema.shape, connectionTypes: z.array(z.string()) }),
    createdBy: z.string(),
    recipientCount: z.number(),
    pendingCount: z.number(),
    sentCount: z.number(),
    failedCount: z.number(),
    suppressedCount: z.number(),
    status: z
      .enum(['draft', 'scheduled', 'sending', 'interrupted', 'sent', 'partial'])
      .describe('interrupted: the process stopped mid-send; retry resumes the pending recipients'),
    createdAt: isoDatetimeToDate,
    updatedAt: isoDatetimeToDate,
    scheduledAt: isoDatetimeToDate.nullable(),
    startedAt: isoDatetimeToDate.nullable(),
    completedAt: isoDatetimeToDate.nullable(),
  })
  .meta({ id: 'EmailCampaignDto' });

const EmailCampaignResponseSchema = z
  .object({ campaign: EmailCampaignSchema })
  .meta({ id: 'EmailCampaignResponseDto' });

const EmailCampaignListQuerySchema = z
  .object({ ...CursorPaginationSchema.shape, stage: z.enum(['draft', 'scheduled', 'dispatched']).optional() })
  .meta({ id: 'EmailCampaignListQueryDto' });

const EmailCampaignListResponseSchema = z
  .object({ items: z.array(EmailCampaignSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'EmailCampaignListResponseDto' });

const EmailRecipientStatusSchema = z.enum(['pending', 'sent', 'failed', 'suppressed']);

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

const EmailSuppressionReasonSchema = z.enum(['unsubscribed', 'complained', 'bounced']);

const EmailSuppressionSchema = z
  .object({
    id: z.string(),
    email: z.string(),
    reason: EmailSuppressionReasonSchema,
    source: z.string(),
    detail: z.string().nullable(),
    createdAt: isoDatetimeToDate,
  })
  .meta({ id: 'EmailSuppressionDto' });

const EmailSuppressionListQuerySchema = z
  .object({ ...CursorPaginationSchema.shape, q: singleLineText.max(200).optional() })
  .meta({ id: 'EmailSuppressionListQueryDto' });

const EmailSuppressionListResponseSchema = z
  .object({ items: z.array(EmailSuppressionSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'EmailSuppressionListResponseDto' });

const EmailSuppressionCreateRequestSchema = z
  .object({
    email: z.email(),
    reason: EmailSuppressionReasonSchema.default('unsubscribed'),
    detail: singleLineText.max(500).optional(),
  })
  .meta({ id: 'EmailSuppressionCreateRequestDto' });

const EmailSuppressionResponseSchema = z
  .object({ suppression: EmailSuppressionSchema })
  .meta({ id: 'EmailSuppressionResponseDto' });

export type EmailCategory = z.infer<typeof EmailCategorySchema>;
export type EmailAudience = z.infer<typeof EmailAudienceSchema>;
export type EmailRecipient = z.infer<typeof EmailRecipientSchema>;
export type EmailCampaignStatus = z.infer<typeof EmailCampaignSchema>['status'];

export class EmailAudienceRequestDto extends createZodDto(EmailAudienceRequestSchema) {}
export class EmailAudienceResponseDto extends createZodDto(EmailAudienceResponseSchema) {}
export class EmailPreviewRequestDto extends createZodDto(EmailPreviewRequestSchema) {}
export class EmailPreviewResponseDto extends createZodDto(EmailPreviewResponseSchema) {}
export class EmailTestRequestDto extends createZodDto(EmailTestRequestSchema) {}
export class EmailCampaignCreateRequestDto extends createZodDto(EmailCampaignCreateRequestSchema) {}
export class EmailDraftRequestDto extends createZodDto(EmailDraftRequestSchema) {}
export class EmailCampaignSendRequestDto extends createZodDto(EmailCampaignSendRequestSchema) {}
export class EmailCampaignDto extends createZodDto(EmailCampaignSchema) {}
export class EmailCampaignResponseDto extends createZodDto(EmailCampaignResponseSchema) {}
export class EmailCampaignListQueryDto extends createZodDto(EmailCampaignListQuerySchema) {}
export class EmailCampaignListResponseDto extends createZodDto(EmailCampaignListResponseSchema) {}
export class EmailCampaignRecipientListQueryDto extends createZodDto(EmailCampaignRecipientListQuerySchema) {}
export class EmailCampaignRecipientListResponseDto extends createZodDto(EmailCampaignRecipientListResponseSchema) {}
export class EmailSuppressionListQueryDto extends createZodDto(EmailSuppressionListQuerySchema) {}
export class EmailSuppressionListResponseDto extends createZodDto(EmailSuppressionListResponseSchema) {}
export class EmailSuppressionCreateRequestDto extends createZodDto(EmailSuppressionCreateRequestSchema) {}
export class EmailSuppressionResponseDto extends createZodDto(EmailSuppressionResponseSchema) {}
