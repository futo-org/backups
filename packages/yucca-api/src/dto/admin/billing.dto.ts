import { billingAdminActionSchema, billingAdminResultSchema, isoDatetimeToDate } from '@common/server';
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

export class UserBillingResponseDto extends createZodDto(UserBillingResponseSchema) {}
export class UserBillingActionDto extends createZodDto(
  z.object({ request: billingAdminActionSchema }).meta({ id: 'UserBillingActionDto' }),
) {}
export class UserBillingActionResultDto extends createZodDto(
  billingAdminResultSchema.meta({ id: 'UserBillingActionResultDto' }),
) {}
