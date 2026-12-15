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
