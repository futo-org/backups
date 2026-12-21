import type { StringValue } from 'ms';
import { currentRegionCode, isCheckoutCountry } from 'src/utils/country.js';
import { z } from 'zod';

const countryList = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((code) => code.trim().toUpperCase())
      .filter(Boolean),
  )
  .refine((codes) => codes.every((code) => /^[A-Z]{2}$/.test(code) && isCheckoutCountry(currentRegionCode(code))), {
    message: 'Every entry must be a known two-letter country code',
  })
  .transform((codes) => codes.map((code) => currentRegionCode(code)));

export const duration = (fallback: string) =>
  z
    .string()
    .regex(/^\d+\s*(ms|s|m|h|d|w|y)$/i, 'Expected a duration like "1d", "30m", "3600s"')
    .default(fallback)
    .transform((value): StringValue => value as StringValue);

export const jwtKeys = z
  .object({
    JWT_PRIVATE_KEY: z.string().optional(),
    JWT_HYBRID_PRIVATE_KEY: z.string().optional(),
  })
  .refine((value) => value.JWT_PRIVATE_KEY || value.JWT_HYBRID_PRIVATE_KEY, {
    message: 'JWT_PRIVATE_KEY or JWT_HYBRID_PRIVATE_KEY is required',
    path: ['JWT_HYBRID_PRIVATE_KEY'],
  });

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test', 'provision']).default('development'),

  POSTGRES_HOST: z.string(),
  POSTGRES_PORT: z.coerce.number().default(5432),
  POSTGRES_USERNAME: z.string(),
  POSTGRES_PASSWORD: z.string(),
  POSTGRES_DATABASE: z.string(),
  POSTGRES_SSL: z.union([z.enum(['require', 'allow', 'prefer', 'verify-full']), z.boolean()]).default(false),

  TOPOLOGY_FILE: z.string().default('./topology.dev.json'),
  LEGACY_SITE_CODE: z.string(),
  LEGACY_STORAGE_CLUSTER_CODE: z.string(),

  DISCORD_INVITE_RECYCLING_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),

  // Lets webhooks use plain http and reach loopback/private addresses; only for local development and tests.
  WEBHOOK_ALLOW_PRIVATE_NETWORKS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),

  WEB_BASE_URL: z.url().default('http://localhost:5173'),
  // Marketing campaigns are refused while it is unset.
  EMAIL_UNSUBSCRIBE_SECRET: z.string().default(''),
  EMAIL_POSTAL_ADDRESS: z.string().default(''),

  STRIPE_SECRET_KEY: z
    .string()
    .regex(/^(sk|rk)_(test|live)_/, 'Expected a Stripe secret or restricted key')
    .or(z.literal(''))
    .default(''),
  STRIPE_WEBHOOK_SECRET: z
    .string()
    .regex(/^whsec_/, 'Expected a Stripe webhook signing secret')
    .or(z.literal(''))
    .default(''),
  STRIPE_PRICE_ID: z
    .string()
    .regex(/^price_/, 'Expected a Stripe price id')
    .or(z.literal(''))
    .default(''),
  STRIPE_PUBLISHABLE_KEY: z
    .string()
    .regex(/^pk_(test|live)_/, 'Expected a Stripe publishable key')
    .or(z.literal(''))
    .default(''),
  BILLING_RETURN_URL: z.url().or(z.literal('')).default(''),
  BILLING_SELF_MANAGED_COUNTRIES: countryList.prefault('US'),
  BILLING_REFUSED_COUNTRIES: countryList.prefault('AC,CN,CU,IR,KP,RU,SY,TA,XK'),
  BILLING_STARTS_AT: z.iso
    .date()
    .or(z.literal(''))
    .default('')
    .transform((day) => (day ? new Date(`${day}T00:00:00Z`) : null)),
  BILLING_MINIMUM_MEGABYTE_MONTHS: z.coerce.number().int().min(0).default(125_952),
  BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE: z
    .literal('')
    .transform(() => null)
    .or(z.coerce.number().int().min(0))
    .default(null),
  BILLING_MINIMUM_CHARGE: z.coerce.number().int().min(0).default(4200),
  BILLING_MAX_CARRIED_PERIODS: z.coerce.number().int().min(0).default(2),
});

export const envSchema = schema.superRefine((value, context) => {
  const hasStripe = value.STRIPE_SECRET_KEY !== '';
  const required: (keyof typeof value)[] = [
    ...(value.BILLING_STARTS_AT && !hasStripe ? (['STRIPE_SECRET_KEY'] as const) : []),
    ...(hasStripe ? (['STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_ID', 'BILLING_RETURN_URL'] as const) : []),
    ...(hasStripe && value.BILLING_SELF_MANAGED_COUNTRIES.length > 0 ? (['STRIPE_PUBLISHABLE_KEY'] as const) : []),
  ];

  for (const name of required) {
    if (!value[name]) {
      context.addIssue({ code: 'custom', message: `${name} is required for billing`, path: [name] });
    }
  }
});

export const env = envSchema.parse(process.env);
