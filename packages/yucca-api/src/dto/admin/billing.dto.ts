import { isoDatetimeToDate, storageGrantTemplates } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { StorageBalanceSchema } from 'src/dto/billing.dto.js';
import {
  BillingInactiveReason,
  BillingNoticeKind,
  BillingProviderName,
  BillingRoute,
  BillingStatus,
} from 'src/schema/enum.js';
import { z } from 'zod';

const UserBillingResponseSchema = z
  .object({
    billing: z
      .object({
        provider: z.enum(BillingProviderName),
        providerCustomerId: z.string(),
        subscription: z
          .object({
            status: z.enum(BillingStatus),
            route: z.enum(BillingRoute),
            currentPeriodEnd: isoDatetimeToDate,
            cancelAt: isoDatetimeToDate.nullable(),
            endedAt: isoDatetimeToDate.nullable(),
          })
          .nullable(),
        usage: z.array(
          z.object({
            day: isoDatetimeToDate,
            megabyteMonths: z.number(),
            reportedAt: isoDatetimeToDate.nullable(),
            reportAttempts: z.number(),
            lastReportError: z.string().nullable(),
          }),
        ),
        statements: z.array(
          z.object({
            providerInvoiceId: z.string(),
            status: z.string(),
            total: z.number(),
            currency: z.string(),
            periodEnd: isoDatetimeToDate,
          }),
        ),
        statusChanges: z.array(
          z.object({
            id: z.uuid(),
            toStatus: z.enum(BillingStatus),
            reason: z.string(),
            changedAt: isoDatetimeToDate,
          }),
        ),
        providerEvents: z.array(
          z.object({ providerEventId: z.string(), type: z.string(), occurredAt: isoDatetimeToDate }),
        ),
      })
      .nullable(),
  })
  .meta({ id: 'UserBillingResponseDto' });

export const StaffReasonSchema = z.string().trim().min(1, 'Enter a reason').max(500);

const UserBillingReasonSchema = z.object({ reason: StaffReasonSchema }).meta({ id: 'UserBillingReasonDto' });

const UserBillingCancelSchema = z
  .object({
    reason: StaffReasonSchema,
    immediately: z.boolean().describe('End now instead of at the end of the period'),
  })
  .meta({ id: 'UserBillingCancelDto' });

const UserBillingProviderUrlSchema = z.object({ url: z.url() }).meta({ id: 'UserBillingProviderUrlDto' });

export class UserBillingResponseDto extends createZodDto(UserBillingResponseSchema) {}
export class UserBillingReasonDto extends createZodDto(UserBillingReasonSchema) {}
export class UserBillingCancelDto extends createZodDto(UserBillingCancelSchema) {}
export class UserBillingProviderUrlDto extends createZodDto(UserBillingProviderUrlSchema) {}

export const FreeGigabytesSchema = z
  .int()
  .positive()
  .max(Math.floor(Number.MAX_SAFE_INTEGER / 1_000_000_000));

const BillingEntitlementSchema = z
  .object({
    id: z.uuid(),
    userId: z.uuid().nullable(),
    email: z.string().nullable(),
    domain: z.string().nullable(),
    freeGigabytes: FreeGigabytesSchema.nullable(),
    requiresSubscription: z.boolean(),
    keepMinimum: z.boolean(),
    endsAt: isoDatetimeToDate.nullable().describe('Null when it never ends'),
    revokedAt: isoDatetimeToDate.nullable(),
    revokedBy: z.string().nullable(),
    reason: z.string(),
    createdBy: z.string(),
    createdAt: isoDatetimeToDate,
  })
  .meta({ id: 'BillingEntitlementDto' });

const EntitlementFields = {
  requiresSubscription: z
    .boolean()
    .optional()
    .describe('Only discount storage while the payer is subscribed. Defaults to false.'),
  keepMinimum: z
    .boolean()
    .optional()
    .describe('Keep the base plan charge and add this storage to the plan. Requires a subscription.'),
  endsAt: isoDatetimeToDate.nullable().describe('When storage stops being free; null keeps it free forever'),
  reason: StaffReasonSchema,
};

const validMinimum = (grant: { keepMinimum?: boolean; requiresSubscription?: boolean }) =>
  !grant.keepMinimum || grant.requiresSubscription === true;

const UserBillingEntitlementCreateSchema = z
  .strictObject({
    ...EntitlementFields,
    emailTemplate: z
      .enum(storageGrantTemplates)
      .optional()
      .describe('Send this message to the user. Omit to grant silently.'),
    freeGigabytes: FreeGigabytesSchema.optional().describe('Whole GB of free storage. Omit for unlimited storage.'),
  })
  .refine(validMinimum, 'Keeping the base price requires a subscription')
  .meta({ id: 'UserBillingEntitlementCreateDto' });

const UserBillingEntitlementCreatedSchema = BillingEntitlementSchema.extend({
  emailStatus: z
    .enum(['queued', 'skipped', 'failed'])
    .optional()
    .describe('Outcome of the requested email. Omitted for silent grants.'),
}).meta({ id: 'UserBillingEntitlementCreatedDto' });

const BillingDomainEntitlementCreateSchema = z
  .strictObject({
    ...EntitlementFields,
    domain: z
      .string()
      .trim()
      .toLowerCase()
      .transform((domain) => domain.replace(/^@/, ''))
      .pipe(z.string().regex(/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'Enter a domain')),
  })
  .refine(validMinimum, 'Keeping the base price requires a subscription')
  .meta({ id: 'BillingDomainEntitlementCreateDto' });

const BillingEntitlementListSchema = z
  .object({ entitlements: z.array(BillingEntitlementSchema) })
  .meta({ id: 'BillingEntitlementListDto' });

const UserBillingEntitlementsSchema = z
  .object({
    storageCredits: StorageBalanceSchema.optional(),
    familyOwnerId: z.uuid().optional().describe("When present, the family owner's grants determine current storage."),
    current: z
      .object({
        endsAt: isoDatetimeToDate.nullable(),
        freeGigabytes: FreeGigabytesSchema.optional(),
        overQuota: z.boolean().optional(),
        requiresSubscription: z.boolean().optional(),
        keepMinimum: z.boolean().optional(),
        minimumWaivedGigabytes: FreeGigabytesSchema.optional(),
        minimumWaivedUntil: isoDatetimeToDate.optional(),
      })
      .nullable()
      .describe("This user's largest eligible free storage allowance, if any"),
    entitlements: z.array(BillingEntitlementSchema).describe("This user's own entitlements and their domain's"),
  })
  .meta({ id: 'UserBillingEntitlementsDto' });

export class BillingEntitlementDto extends createZodDto(BillingEntitlementSchema) {}
export class UserBillingEntitlementCreatedDto extends createZodDto(UserBillingEntitlementCreatedSchema) {}
export class UserBillingEntitlementCreateDto extends createZodDto(UserBillingEntitlementCreateSchema) {}
export class BillingDomainEntitlementCreateDto extends createZodDto(BillingDomainEntitlementCreateSchema) {}
export class BillingEntitlementListDto extends createZodDto(BillingEntitlementListSchema) {}
export class UserBillingEntitlementsDto extends createZodDto(UserBillingEntitlementsSchema) {}

const BillingCustomerRefFields = {
  userId: z.uuid().nullable().describe('Null once the user is deleted'),
  email: z.string().nullable(),
};

const BillingSubscriptionRefFields = {
  ...BillingCustomerRefFields,
  subscriptionId: z.uuid(),
  status: z.enum(BillingStatus),
  inactiveReason: z.enum(BillingInactiveReason).nullable(),
  currency: z.string(),
};

const listOf = <T extends z.ZodType>(item: T) =>
  z.object({
    total: z.number().describe('Matching rows, of which at most the first page is listed'),
    items: z.array(item),
  });

const BillingSubscriptionCountsSchema = z
  .object({
    new: z.number().describe('Open subscriptions whose first payment has not completed'),
    active: z.number(),
    pastDue: z.number().describe('Active subscriptions in their grace period after a failed payment'),
    inactive: z.number(),
    paused: z.number().describe('Inactive because a payment failed'),
    cancelling: z.number().describe('Open subscriptions scheduled to cancel'),
    endedRecently: z.number(),
  })
  .meta({ id: 'BillingSubscriptionCountsDto' });

const BillingCurrencyTotalsSchema = z
  .object({
    currency: z.string(),
    currentPeriodEstimate: z.number().describe('Usage so far in open periods, minimums applied, in minor units'),
    outstanding: z.number(),
    outstandingCount: z.number(),
    paidRecently: z.number(),
  })
  .meta({ id: 'BillingCurrencyTotalsDto' });

const BillingOutstandingStatementSchema = z
  .object({
    ...BillingCustomerRefFields,
    providerInvoiceId: z.string(),
    status: z.string(),
    periodStart: isoDatetimeToDate,
    periodEnd: isoDatetimeToDate,
    amount: z.number(),
    currency: z.string(),
    documentUrl: z.string().nullable(),
    paymentFailedAt: isoDatetimeToDate.nullable(),
  })
  .meta({ id: 'BillingOutstandingStatementDto' });

const BillingPaymentFailureSchema = z
  .object({
    ...BillingSubscriptionRefFields,
    paymentFailedAt: isoDatetimeToDate.nullable(),
    pausesAt: isoDatetimeToDate.nullable().describe('When backups pause unless the payment succeeds'),
    inactiveSince: isoDatetimeToDate.nullable(),
  })
  .meta({ id: 'BillingPaymentFailureDto' });

const BillingUnreportedUsageSchema = z
  .object({
    ...BillingSubscriptionRefFields,
    days: z.number(),
    oldestDay: isoDatetimeToDate,
    reportAttempts: z.number(),
    lastReportError: z.string().nullable(),
  })
  .meta({ id: 'BillingUnreportedUsageDto' });

const BillingMeteringSchema = z
  .object({
    staleAfterDays: z.number(),
    unreportedDays: z.number(),
    staleDays: z.number(),
    failingDays: z.number(),
    oldestUnreportedDay: isoDatetimeToDate.nullable(),
    subscriptions: listOf(BillingUnreportedUsageSchema),
  })
  .meta({ id: 'BillingMeteringDto' });

const BillingCarriedOverSchema = z
  .object({
    ...BillingSubscriptionRefFields,
    periods: z.number().describe('Periods the balance has been carried'),
    megabyteMonths: z.number(),
    amount: z.number(),
    currentPeriodEnd: isoDatetimeToDate,
  })
  .meta({ id: 'BillingCarriedOverDto' });

const BillingPeriodSchema = z
  .object({
    ...BillingSubscriptionRefFields,
    currentPeriodEnd: isoDatetimeToDate,
    cancelAt: isoDatetimeToDate.nullable(),
    endedAt: isoDatetimeToDate.nullable(),
  })
  .meta({ id: 'BillingPeriodDto' });

const BillingRetentionSchema = z
  .object({
    ...BillingSubscriptionRefFields,
    stoppedAt: isoDatetimeToDate,
    keptUntil: isoDatetimeToDate,
    deletedBy: isoDatetimeToDate,
    lastNotice: z.object({ kind: z.enum(BillingNoticeKind), createdAt: isoDatetimeToDate }).nullable(),
  })
  .meta({ id: 'BillingRetentionDto' });

const BillingNoticeSchema = z
  .object({ ...BillingCustomerRefFields, id: z.uuid(), kind: z.enum(BillingNoticeKind), createdAt: isoDatetimeToDate })
  .meta({ id: 'BillingNoticeDto' });

const BillingOverviewSchema = z
  .object({
    generatedAt: isoDatetimeToDate,
    recentDays: z.number().describe('Window of the "recently" figures'),
    subscriptions: BillingSubscriptionCountsSchema,
    customers: z.number(),
    entitledUsers: z.number().describe('Users with a storage allowance through their current payer'),
    currencies: z.array(BillingCurrencyTotalsSchema),
    outstanding: listOf(BillingOutstandingStatementSchema),
    paymentFailures: listOf(BillingPaymentFailureSchema),
    metering: BillingMeteringSchema,
    carriedOver: listOf(BillingCarriedOverSchema),
    renewals: listOf(BillingPeriodSchema),
    cancellations: listOf(BillingPeriodSchema),
    retention: listOf(BillingRetentionSchema),
    notices: z.object({
      counts: z.array(z.object({ kind: z.enum(BillingNoticeKind), count: z.number() })),
      recent: listOf(BillingNoticeSchema),
    }),
  })
  .meta({ id: 'BillingOverviewDto' });

const BillingPaymentFailureDetailSchema = z
  .object({
    subscriptionId: z.uuid(),
    amountDue: z.number(),
    currency: z.string(),
    reason: z.string().nullable(),
    card: z.object({ brand: z.string(), last4: z.string() }).nullable(),
    needsAuthentication: z.boolean(),
    paymentUrl: z.string().nullable(),
  })
  .meta({ id: 'BillingPaymentFailureDetailDto' });

const BillingPaymentFailureDetailsSchema = z
  .object({
    enabled: z.boolean().describe('False when the provider is not configured, so nothing was looked up'),
    unavailable: z.number().describe('Subscriptions whose details the provider failed to return'),
    items: z.array(BillingPaymentFailureDetailSchema),
  })
  .meta({ id: 'BillingPaymentFailureDetailsDto' });

export class BillingOverviewDto extends createZodDto(BillingOverviewSchema) {}
export class BillingPaymentFailureDetailsDto extends createZodDto(BillingPaymentFailureDetailsSchema) {}

export class StorageCreditIssueDto extends createZodDto(
  z
    .strictObject({
      requestId: z.uuid(),
      gigabyteMonths: FreeGigabytesSchema,
      endsAt: isoDatetimeToDate.nullable(),
      reason: StaffReasonSchema,
      emailTemplate: z.enum(storageGrantTemplates).optional(),
    })
    .meta({ id: 'StorageCreditIssueDto' }),
) {}
export class StorageCreditResultDto extends createZodDto(
  z
    .object({
      id: z.uuid(),
      created: z.boolean(),
      emailStatus: z.enum(['queued', 'failed', 'skipped']).optional(),
    })
    .meta({ id: 'StorageCreditResultDto' }),
) {}
