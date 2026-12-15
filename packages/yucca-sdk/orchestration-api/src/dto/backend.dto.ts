import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { BackendType, BillingInactiveReason, BillingRoute, BillingStatus } from '../enum.js';

export const BackendTypeSchema = z.enum(BackendType).meta({ id: 'BackendType' });

export const BackendSchema = z
  .object({
    id: z.string(),
    type: BackendTypeSchema,
    description: z.string(),
    isOnline: z.boolean(),
    signedOut: z
      .boolean()
      .optional()
      .describe('Whether FUTO Backups rejected the stored session, so the account must log in again'),
    error: z.string().optional(),
    email: z.string().optional().describe('Email of the FUTO Backups account this server is linked to'),
    webUrl: z
      .string()
      .optional()
      .describe('FUTO Backups web app where the linked account is managed, for backups not held by this server'),
  })
  .meta({ id: 'BackendDto' });

const BackendsResponseSchema = z.object({ backends: z.array(BackendSchema) }).meta({ id: 'BackendsResponseDto' });

const BackendResponseSchema = z.object({ backend: BackendSchema }).meta({ id: 'BackendResponseDto' });

const BackendUsageResponseSchema = z
  .object({
    billableBytes: z
      .int()
      .describe('Billed bytes across every connection of the connected FUTO Backups account, 0 when none is connected'),
  })
  .meta({ id: 'BackendUsageResponseDto' });

const BillingStatementSchema = z
  .object({
    id: z.string(),
    status: z.string(),
    periodStart: z.string(),
    periodEnd: z.string(),
    megabyteMonths: z.int().describe('Usage in this period'),
    carriedOverMegabyteMonths: z.int().describe('Usage from earlier periods charged in this statement'),
    carriedForward: z.boolean().describe('Whether this period was not charged and its usage carried to a later period'),
    subtotal: z.int(),
    tax: z.int(),
    total: z.int(),
    currency: z.string(),
    documentUrl: z.string().nullable(),
  })
  .meta({ id: 'BillingStatementDto' });

const BillingSchema = z
  .object({
    enabled: z.boolean().describe('Whether FUTO Backups takes payments'),
    required: z.boolean().describe('Whether new backups need an active subscription'),
    startsAt: z.string().nullable().describe('When usage starts being charged, in UTC'),
    gracePeriodDays: z.int().describe('How long backups continue after a failed payment'),
    retentionDays: z.int().describe('How long data is kept after a subscription ends'),
    status: z.enum(BillingStatus).meta({ id: 'BillingStatus' }).nullable(),
    route: z.enum(BillingRoute).meta({ id: 'BillingRoute' }).nullable(),
    currentPeriodStart: z.string().nullable(),
    currentPeriodEnd: z.string().nullable(),
    cancelAt: z.string().nullable(),
    inactiveReason: z
      .enum(BillingInactiveReason)
      .meta({ id: 'BillingInactiveReason' })
      .nullable()
      .describe('Why the subscription is inactive, when it is'),
    paymentFailedAt: z.string().nullable().describe('When the current payment failure started'),
    estimate: z
      .object({
        megabyteMonths: z.int(),
        carriedOverMegabyteMonths: z.int().describe('Usage from earlier periods not charged yet'),
        amount: z.int().describe('In the minor unit of the currency, including carried-over usage'),
        currency: z.string(),
      })
      .nullable(),
    statements: z.array(BillingStatementSchema),
    activeBackups: z
      .int()
      .describe('Backups this account pays for, or must pay for to keep. 0 when someone else pays.'),
    payer: z
      .object({ name: z.string(), backupsAllowed: z.boolean() })
      .nullable()
      .describe("The family's owner, when someone else pays for this account"),
    coveredUntil: z
      .string()
      .nullable()
      .describe('When the family this account left today stops paying for its backups'),
  })
  .meta({ id: 'BillingDto' });

const CreateLocalBackendRequestSchema = z.object({ path: z.string() }).meta({ id: 'CreateLocalBackendRequestDto' });

const BackendReferenceSchema = z.object({ id: z.string(), name: z.string() }).meta({ id: 'BackendReferenceDto' });

const BackendReferencesResponseSchema = z
  .object({
    repositories: z.array(BackendReferenceSchema).describe('Repositories this server stores on the backend'),
    schedules: z.array(BackendReferenceSchema).describe('Backup schedules that include one of those repositories'),
    immichIntegration: z.boolean().describe('Whether the Immich integration backs up to this backend'),
    canDeleteData: z.boolean().describe('Whether this server can delete the repository data stored on the backend'),
  })
  .meta({ id: 'BackendReferencesResponseDto' });

const BackendDeleteRequestSchema = z
  .object({
    deleteData: z
      .boolean()
      .default(false)
      .describe('Also delete the repository data on the backend; by default only this server forgets it'),
    detachSchedules: z
      .boolean()
      .default(false)
      .describe('Remove the backend repositories from the backup schedules that include them'),
  })
  .meta({ id: 'BackendDeleteRequestDto' });

export class BackendDto extends createZodDto(BackendSchema) {}
export class BackendsResponseDto extends createZodDto(BackendsResponseSchema) {}
export class BackendResponseDto extends createZodDto(BackendResponseSchema) {}
export class BackendUsageResponseDto extends createZodDto(BackendUsageResponseSchema) {}
export class BillingDto extends createZodDto(BillingSchema) {}
export class CreateLocalBackendRequestDto extends createZodDto(CreateLocalBackendRequestSchema) {}
export class BackendReferencesResponseDto extends createZodDto(BackendReferencesResponseSchema) {}
export class BackendDeleteRequestDto extends createZodDto(BackendDeleteRequestSchema) {}
