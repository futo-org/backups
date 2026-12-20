import { isoDatetimeToDate } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { BillingInactiveReason, BillingRoute, BillingStatus } from 'src/schema/enum.js';
import { currentRegionCode, isCheckoutCountry } from 'src/utils/country.js';
import { z } from 'zod';

const CountrySchema = z
  .string()
  .regex(/^[A-Za-z]{2}$/, 'Enter a two-letter country code')
  .transform(currentRegionCode)
  .refine(isCheckoutCountry, 'Select the country of your billing address');

const BillingCheckoutRequestSchema = z
  .object({
    country: CountrySchema,
  })
  .meta({ id: 'BillingCheckoutRequestDto' });

const BillingRedirectSchema = z
  .object({
    url: z.url().describe('Where to send the browser next'),
  })
  .meta({ id: 'BillingRedirectDto' });

const BillingPaymentFormSchema = z.object({
  publishableKey: z.string(),
  customerSessionClientSecret: z.string(),
  ipConfirmationUrl: z
    .url()
    .nullable()
    .describe("POST this URL from client to confirm the client's IP for billing purposes"),
});

const BillingCheckoutSchema = z
  .object({
    url: z.url().nullable().describe("Where to send the browser to pay on Stripe's page"),
    payment: BillingPaymentFormSchema.nullable().describe(
      'What the card form on the billing page needs, for countries paid there',
    ),
  })
  .meta({ id: 'BillingCheckoutDto' });

const BillingPaymentMethodSchema = z
  .object({
    url: z.url().nullable().describe("Where to send the browser to change the card on Stripe's page"),
    form: BillingPaymentFormSchema.extend({ country: z.string() })
      .nullable()
      .describe('What the card form on the billing page needs, for subscriptions paid there'),
  })
  .meta({ id: 'BillingPaymentMethodDto' });

const BillingIpConfirmationQuerySchema = z
  .object({
    token: z.string().min(1),
  })
  .meta({ id: 'BillingIpConfirmationQueryDto' });

const BillingPaymentMethodReplaceRequestSchema = z
  .object({
    confirmationToken: z.string().min(1).describe('The ConfirmationToken the card form made'),
  })
  .meta({ id: 'BillingPaymentMethodReplaceRequestDto' });

const BillingPaymentMethodFinishRequestSchema = z
  .object({
    setupIntent: z.string().min(1).describe('The card setup whose bank check just finished'),
  })
  .meta({ id: 'BillingPaymentMethodFinishRequestDto' });

const BillingPaymentMethodResultSchema = z
  .object({
    status: z.enum(['replaced', 'requires_action']),
    setupIntent: z.string(),
    clientSecret: z.string().nullable().describe('For the bank check the browser must show, when one is needed'),
  })
  .meta({ id: 'BillingPaymentMethodResultDto' });

const BillingPaymentRequestSchema = z
  .object({
    country: CountrySchema,
    confirmationToken: z.string().min(1).describe('The ConfirmationToken the card form made'),
  })
  .meta({ id: 'BillingPaymentRequestDto' });

const BillingPaymentFinishRequestSchema = z
  .object({
    subscription: z.string().min(1).describe('The subscription whose bank check just finished'),
  })
  .meta({ id: 'BillingPaymentFinishRequestDto' });

const BillingPaymentSchema = z
  .object({
    status: z.enum(['active', 'requires_action']),
    subscription: z.string(),
    clientSecret: z.string().nullable().describe('For the bank check the browser must show, when one is needed'),
  })
  .meta({ id: 'BillingPaymentDto' });

const BillingCountriesSchema = z
  .object({
    countries: z.array(
      z.object({
        code: z.string().describe('ISO 3166-1 alpha-2 code checkout accepts'),
        supported: z.boolean().describe('Whether FUTO Backups can take payments from this country'),
        route: z.enum(BillingRoute).nullable().describe('Where this country pays, when it can'),
      }),
    ),
  })
  .meta({ id: 'BillingCountriesDto' });

const BillingUsageDaySchema = z.object({
  day: z.iso.date(),
  megabyteMonths: z.int(),
});

const BillingStatementSchema = z.object({
  id: z.uuid(),
  status: z.string(),
  periodStart: isoDatetimeToDate,
  periodEnd: isoDatetimeToDate,
  megabyteMonths: z.int().describe('Usage in this period'),
  carriedOverMegabyteMonths: z.int().describe('Usage from earlier periods charged in this statement'),
  carriedForward: z.boolean().describe('Whether this period was not charged and its usage carried to a later period'),
  subtotal: z.int(),
  tax: z.int(),
  total: z.int(),
  currency: z.string(),
  documentUrl: z.url().nullable(),
});

const BillingPricingSchema = z
  .object({
    pricePerTerabyteMonth: z
      .string()
      .nullable()
      .describe('Price per terabyte-month for new subscriptions, in cents/minor unit. Null when it cannot be read.'),
    currency: z.string().nullable().describe('Currency of the price'),
    minimumMegabyteMonths: z.int().describe('The least usage a period with any usage is charged for'),
    minimumMegabyteMonthsCharge: z
      .int()
      .nullable()
      .describe('What the least usage costs, in cents/minor unit. Null charges it at the price.'),
    startsAt: isoDatetimeToDate.nullable().describe('When usage starts being charged, in UTC'),
  })
  .meta({ id: 'BillingPricingDto' });

const StorageAllowanceSchema = z.object({
  freeGigabytes: z
    .int()
    .positive()
    .optional()
    .describe('Free decimal GB shared by the family. Omitted for unlimited storage.'),
  overQuota: z.boolean().optional().describe('Whether current billable storage exceeds the allowance.'),
  endsAt: isoDatetimeToDate.nullable().describe('When storage stops being free. Null when it never does.'),
});

export const StorageBalanceSchema = z.object({
  available: z.number(),
  covered: z.number(),
  periodEnd: isoDatetimeToDate.nullable(),
  minimum: z.number(),
  access: z.boolean(),
  history: z.array(
    z.object({
      id: z.uuid(),
      source: z.enum(['staff', 'offer', 'purchase']),
      createdAt: isoDatetimeToDate,
      endsAt: isoDatetimeToDate.nullable(),
      revokedAt: isoDatetimeToDate.nullable(),
      amount: z.number(),
      spent: z.number(),
      available: z.number(),
    }),
  ),
});

const BillingSchema = z
  .object({
    enabled: z.boolean().describe('Whether this deployment takes payments'),
    required: z.boolean().describe('Whether new backups need an active subscription'),
    startsAt: isoDatetimeToDate.nullable().describe('When usage starts being charged, in UTC'),
    started: z.boolean().describe('Whether usage is being charged'),
    pricePerTerabyteMonth: z
      .string()
      .nullable()
      .describe(
        'Price per terabyte-month this account pays, in cents/minor unit. Read from the provider on every request.',
      ),
    currency: z.string().nullable().describe('Currency of the price and the minimum charge'),
    minimumCharge: z.int().nullable().describe('Minimum required charge, in cents/minor unit.'),
    minimumMegabyteMonths: z.int().describe('The least usage a period with any usage is charged for'),
    minimumMegabyteMonthsCharge: z
      .int()
      .nullable()
      .describe('What the least usage costs, in cents/minor unit. Null charges it at the price.'),
    gracePeriodDays: z.int().describe('How long backups continue after a failed payment'),
    retentionDays: z.int().describe('How long data is kept after a subscription ends'),
    rejoinWaitDays: z
      .int()
      .describe('How long a user who leaves or is removed from a family waits before joining another'),
    status: z.enum(BillingStatus).meta({ id: 'BillingStatus' }).nullable(),
    route: z.enum(BillingRoute).meta({ id: 'BillingRoute' }).nullable(),
    currentPeriodStart: isoDatetimeToDate.nullable(),
    currentPeriodEnd: isoDatetimeToDate.nullable(),
    cancelAt: isoDatetimeToDate.nullable(),
    inactiveReason: z
      .enum(BillingInactiveReason)
      .meta({ id: 'BillingInactiveReason' })
      .nullable()
      .describe('Why the subscription is inactive, when it is'),
    paymentFailedAt: isoDatetimeToDate.nullable().describe('When the current payment failure started'),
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
      .describe(
        "Backups this user pays for, or must pay for to keep, including their family members'. 0 when someone else pays.",
      ),
    billableBytes: z
      .int()
      .describe("Storage this user pays for now, in bytes, including their family members'. 0 when someone else pays."),
    payer: z
      .object({
        name: z.string(),
        backupsAllowed: z.boolean(),
      })
      .nullable()
      .describe("The family's owner, when someone else pays for this account"),
    coveredUntil: isoDatetimeToDate
      .nullable()
      .describe('When the family this user left today stops paying for their backups'),
    entitlement: StorageAllowanceSchema.nullable().describe(
      'Free storage covering all current usage without a subscription.',
    ),
    storageCredits: StorageBalanceSchema.optional(),
    storageAllowance: StorageAllowanceSchema.optional().describe(
      'Limited storage available without a subscription, including when over quota.',
    ),
    subscriptionEntitlement: StorageAllowanceSchema.extend({
      active: z.boolean().describe('Whether the payer has an active subscription.'),
      keepMinimum: z
        .boolean()
        .optional()
        .describe('This allowance is additional to the base plan, whose minimum still applies.'),
      minimumWaivedGigabytes: z
        .int()
        .positive()
        .optional()
        .describe('Storage covered by a separate grant that also waives the minimum.'),
      minimumWaivedUntil: isoDatetimeToDate.optional().describe('When the separate base price waiver ends.'),
    })
      .optional()
      .describe('Larger allowance available with a subscription. Replaces the subscription-free allowance.'),
  })
  .meta({ id: 'BillingDto' });

const BillingUsageSchema = z
  .object({
    periods: z
      .array(
        z.object({
          periodStart: isoDatetimeToDate,
          periodEnd: isoDatetimeToDate,
          usage: z.array(BillingUsageDaySchema),
        }),
      )
      .describe('Billing periods with recorded usage, newest first'),
  })
  .meta({ id: 'BillingUsageDto' });

export class BillingCheckoutRequestDto extends createZodDto(BillingCheckoutRequestSchema) {}
export class BillingRedirectDto extends createZodDto(BillingRedirectSchema) {}
export class BillingCheckoutDto extends createZodDto(BillingCheckoutSchema) {}
export class BillingPaymentMethodDto extends createZodDto(BillingPaymentMethodSchema) {}
export class BillingIpConfirmationQueryDto extends createZodDto(BillingIpConfirmationQuerySchema) {}
export class BillingPaymentMethodReplaceRequestDto extends createZodDto(BillingPaymentMethodReplaceRequestSchema) {}
export class BillingPaymentMethodFinishRequestDto extends createZodDto(BillingPaymentMethodFinishRequestSchema) {}
export class BillingPaymentMethodResultDto extends createZodDto(BillingPaymentMethodResultSchema) {}
export class BillingPaymentRequestDto extends createZodDto(BillingPaymentRequestSchema) {}
export class BillingPaymentFinishRequestDto extends createZodDto(BillingPaymentFinishRequestSchema) {}
export class BillingPaymentDto extends createZodDto(BillingPaymentSchema) {}
export class BillingCountriesDto extends createZodDto(BillingCountriesSchema) {}
export class BillingDto extends createZodDto(BillingSchema, { codec: true }) {}
export class BillingPricingDto extends createZodDto(BillingPricingSchema, { codec: true }) {}
export class BillingUsageDto extends createZodDto(BillingUsageSchema, { codec: true }) {}
