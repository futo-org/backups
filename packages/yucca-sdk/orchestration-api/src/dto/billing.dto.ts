import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  BillingInactiveReason,
  BillingPaymentMethodStatus,
  BillingPaymentStatus,
  BillingRoute,
  BillingStatus,
} from '../enum.js';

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

const StorageAllowanceSchema = z.object({
  freeGigabytes: z
    .int()
    .positive()
    .optional()
    .describe('Free decimal GB shared by the family. Omitted for unlimited storage.'),
  overQuota: z.boolean().optional().describe('Whether current billable storage exceeds the allowance.'),
  endsAt: z.string().nullable().describe('When storage stops being free. Null when it never does.'),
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
    startsAt: z.string().nullable().describe('When usage starts being charged, in UTC'),
    webUrl: z.string().describe('The FUTO Backups web app, where the full pricing is published'),
  })
  .meta({ id: 'BillingPricingDto' });

const BillingSchema = z
  .object({
    enabled: z.boolean().describe('Whether FUTO Backups takes payments'),
    required: z.boolean().describe('Whether new backups need an active subscription'),
    startsAt: z.string().nullable().describe('When usage starts being charged, in UTC'),
    started: z.boolean().describe('Whether usage is being charged'),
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
    currency: z.string().nullable().describe('Currency of the price and the minimum charge'),
    minimumCharge: z.int().nullable().describe('Minimum required charge, in cents/minor unit.'),
    estimate: z
      .object({
        megabyteMonths: z.int(),
        carriedOverMegabyteMonths: z.int().describe('Usage from earlier periods not charged yet'),
        amount: z.int().describe('In the minor unit of the currency, including carried-over usage'),
        currency: z.string(),
      })
      .nullable(),
    statements: z.array(BillingStatementSchema),
    billableBytes: z.int().optional().describe('Current billable storage in bytes, including the family.'),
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
    entitlement: StorageAllowanceSchema.nullable().describe(
      'Free storage covering all current usage without a subscription.',
    ),
    storageCredits: z
      .object({
        available: z.int(),
        covered: z.int(),
        periodEnd: z.string().nullable(),
        minimum: z.int(),
        access: z.boolean(),
        history: z.array(
          z.object({
            id: z.uuid(),
            source: z.enum(['staff', 'offer', 'purchase']),
            createdAt: z.string(),
            endsAt: z.string().nullable(),
            revokedAt: z.string().nullable(),
            amount: z.int(),
            spent: z.int(),
            available: z.int(),
          }),
        ),
      })
      .optional(),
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
      minimumWaivedUntil: z.string().optional().describe('When the separate base price waiver ends.'),
    })
      .optional()
      .describe('Larger allowance available with a subscription. Replaces the subscription-free allowance.'),
  })
  .meta({ id: 'BillingDto' });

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

const BillingCheckoutRequestSchema = z.object({ country: z.string() }).meta({ id: 'BillingCheckoutRequestDto' });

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
    url: z.string().nullable().describe("Where to send the browser to pay on Stripe's page"),
    payment: BillingPaymentFormSchema.nullable().describe('What the card form needs, for countries paid there'),
  })
  .meta({ id: 'BillingCheckoutDto' });

const BillingPaymentRequestSchema = z
  .object({
    country: z.string(),
    confirmationToken: z.string().describe('The ConfirmationToken the card form made'),
  })
  .meta({ id: 'BillingPaymentRequestDto' });

const BillingPaymentSchema = z
  .object({
    status: z.enum(BillingPaymentStatus).meta({ id: 'BillingPaymentStatus' }),
    subscription: z.string(),
    clientSecret: z.string().nullable().describe('For the bank check the browser must show, when one is needed'),
  })
  .meta({ id: 'BillingPaymentDto' });

const BillingPaymentFinishRequestSchema = z
  .object({ subscription: z.string().describe('The subscription whose bank check just finished') })
  .meta({ id: 'BillingPaymentFinishRequestDto' });

const BillingPaymentMethodSchema = z
  .object({
    url: z.string().nullable().describe("Where to send the browser to change the card on Stripe's page"),
    form: BillingPaymentFormSchema.extend({ country: z.string() })
      .nullable()
      .describe('What the card form needs, for subscriptions paid there'),
  })
  .meta({ id: 'BillingPaymentMethodDto' });

const BillingPaymentMethodReplaceRequestSchema = z
  .object({ confirmationToken: z.string().describe('The ConfirmationToken the card form made') })
  .meta({ id: 'BillingPaymentMethodReplaceRequestDto' });

const BillingPaymentMethodResultSchema = z
  .object({
    status: z.enum(BillingPaymentMethodStatus).meta({ id: 'BillingPaymentMethodStatus' }),
    setupIntent: z.string(),
    clientSecret: z.string().nullable().describe('For the bank check the browser must show, when one is needed'),
  })
  .meta({ id: 'BillingPaymentMethodResultDto' });

const BillingPaymentMethodFinishRequestSchema = z
  .object({ setupIntent: z.string().describe('The card setup whose bank check just finished') })
  .meta({ id: 'BillingPaymentMethodFinishRequestDto' });

export class BillingDto extends createZodDto(BillingSchema) {}
export class BillingPricingDto extends createZodDto(BillingPricingSchema) {}
export class BillingCountriesDto extends createZodDto(BillingCountriesSchema) {}
export class BillingCheckoutRequestDto extends createZodDto(BillingCheckoutRequestSchema) {}
export class BillingCheckoutDto extends createZodDto(BillingCheckoutSchema) {}
export class BillingPaymentRequestDto extends createZodDto(BillingPaymentRequestSchema) {}
export class BillingPaymentDto extends createZodDto(BillingPaymentSchema) {}
export class BillingPaymentFinishRequestDto extends createZodDto(BillingPaymentFinishRequestSchema) {}
export class BillingPaymentMethodDto extends createZodDto(BillingPaymentMethodSchema) {}
export class BillingPaymentMethodReplaceRequestDto extends createZodDto(BillingPaymentMethodReplaceRequestSchema) {}
export class BillingPaymentMethodResultDto extends createZodDto(BillingPaymentMethodResultSchema) {}
export class BillingPaymentMethodFinishRequestDto extends createZodDto(BillingPaymentMethodFinishRequestSchema) {}
