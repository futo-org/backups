import { isoDatetimeToDate } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { BillingProviderName, BillingRoute, BillingStatus } from 'src/schema/enum.js';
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

const BillingEntitlementSchema = z
  .object({
    id: z.uuid(),
    userId: z.uuid().nullable(),
    email: z.string().nullable(),
    domain: z.string().nullable(),
    endsAt: isoDatetimeToDate.nullable().describe('Null when it never ends'),
    revokedAt: isoDatetimeToDate.nullable(),
    revokedBy: z.string().nullable(),
    reason: z.string(),
    createdBy: z.string(),
    createdAt: isoDatetimeToDate,
  })
  .meta({ id: 'BillingEntitlementDto' });

const EntitlementFields = {
  endsAt: isoDatetimeToDate.nullable().describe('When storage stops being free; null keeps it free forever'),
  reason: StaffReasonSchema,
};

const UserBillingEntitlementCreateSchema = z.object(EntitlementFields).meta({ id: 'UserBillingEntitlementCreateDto' });

const BillingDomainEntitlementCreateSchema = z
  .object({
    ...EntitlementFields,
    domain: z
      .string()
      .trim()
      .toLowerCase()
      .transform((domain) => domain.replace(/^@/, ''))
      .pipe(z.string().regex(/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'Enter a domain')),
  })
  .meta({ id: 'BillingDomainEntitlementCreateDto' });

const BillingEntitlementListSchema = z
  .object({ entitlements: z.array(BillingEntitlementSchema) })
  .meta({ id: 'BillingEntitlementListDto' });

const UserBillingEntitlementsSchema = z
  .object({
    current: z
      .object({ endsAt: isoDatetimeToDate.nullable() })
      .nullable()
      .describe("The entitlement that makes this user's storage free now, if any"),
    entitlements: z.array(BillingEntitlementSchema).describe("This user's own entitlements and their domain's"),
  })
  .meta({ id: 'UserBillingEntitlementsDto' });

export class BillingEntitlementDto extends createZodDto(BillingEntitlementSchema) {}
export class UserBillingEntitlementCreateDto extends createZodDto(UserBillingEntitlementCreateSchema) {}
export class BillingDomainEntitlementCreateDto extends createZodDto(BillingDomainEntitlementCreateSchema) {}
export class BillingEntitlementListDto extends createZodDto(BillingEntitlementListSchema) {}
export class UserBillingEntitlementsDto extends createZodDto(UserBillingEntitlementsSchema) {}
