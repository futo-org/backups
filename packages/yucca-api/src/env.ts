import { Duration } from 'luxon';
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

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test', 'provision']).default('development'),

  YUCCA_API_PORT: z.coerce.number().min(1000),

  JWT_PRIVATE_KEY: z.string().optional(),
  JWT_HYBRID_PRIVATE_KEY: z.string().optional(),
  JWT_EXPIRES_IN: z
    .string()
    .regex(/^\d+\s*(ms|s|m|h|d|w|y)$/i, 'Expected a duration like "1d", "30m", "3600s"')
    .default('1d')
    .transform((value): StringValue => value as StringValue),

  POSTGRES_HOST: z.string(),
  POSTGRES_PORT: z.coerce.number().default(5432),
  POSTGRES_USERNAME: z.string(),
  POSTGRES_PASSWORD: z.string(),
  POSTGRES_DATABASE: z.string(),
  POSTGRES_SSL: z.union([z.enum(['require', 'allow', 'prefer', 'verify-full']), z.boolean()]).default(false),

  INTERNAL_SECRET: z.string().default(''),
  SUPPORT_LOGS_URL: z.url().or(z.literal('')).default(''),
  DISCORD_INVITE_RECYCLING_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),

  OIDC_ISSUER: z.url().transform((url) => new URL(url)),
  OIDC_CLIENT_ID: z.string(),
  OIDC_CLIENT_SECRET: z.string(),
  OIDC_ALLOW_INSECURE: z.coerce.boolean().default(false),
  OIDC_REQUIRE_PKCE: z.coerce.boolean().default(true),
  OIDC_REDIRECT_URI: z.string(),
  OIDC_LOGOUT_REDIRECT_URI: z.string(),
  OIDC_TICKET_REDIRECT_URI: z.string(),
  OIDC_TICKET_MAX_AGE: z.coerce.number().default(300),
  OIDC_SCOPE: z.string().default('openid profile email'),

  OIDC_DEVICE_ISSUER: z.url().transform((url) => new URL(url)),
  OIDC_DEVICE_CLIENT_ID: z.string(),
  OIDC_DEVICE_ALLOW_INSECURE: z.coerce.boolean().default(false),
  OIDC_DEVICE_SCOPE: z.string().default('openid profile email'),

  TICKET_TTL: z.coerce
    .number()
    .default(600)
    .transform((seconds) => Duration.fromObject({ seconds })),

  TOPOLOGY_FILE: z.string().default('./topology.dev.json'),
  API_ROOT: z.string().default('http://localhost:3020/api'),
  LEGACY_SITE_CODE: z.string(),
  LEGACY_STORAGE_CLUSTER_CODE: z.string(),

  // Shared with yucca-admin-api, which signs the unsubscribe links in marketing campaigns.
  EMAIL_UNSUBSCRIBE_SECRET: z.string().default(''),
  // whsec_… signing secret of the Resend webhook that reports bounces and spam complaints.
  RESEND_WEBHOOK_SECRET: z.string().default(''),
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
});

export const envSchema = schema
  .refine((value) => value.JWT_PRIVATE_KEY || value.JWT_HYBRID_PRIVATE_KEY, {
    message: 'JWT_PRIVATE_KEY or JWT_HYBRID_PRIVATE_KEY is required',
    path: ['JWT_HYBRID_PRIVATE_KEY'],
  })
  .superRefine((value, context) => {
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
