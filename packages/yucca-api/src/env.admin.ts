import type { StringValue } from 'ms';
import { z } from 'zod';

const schema = z.object({
  YUCCA_ADMIN_API_PORT: z.coerce.number().min(1000),

  JWT_PRIVATE_KEY: z.string().optional(),
  JWT_HYBRID_PRIVATE_KEY: z.string().optional(),
  JWT_EXPIRES_IN: z
    .string()
    .regex(/^\d+\s*(ms|s|m|h|d|w|y)$/i, 'Expected a duration like "1d", "30m", "3600s"')
    .default('24h')
    .transform((value): StringValue => value as StringValue),

  // Restic repository tokens (POST /repository/:id/url): signed with
  // yucca-api's key so michael accepts them. Optional — the endpoint returns
  // 501 until configured.
  RESTIC_JWT_PRIVATE_KEY: z.string().optional(),
  RESTIC_JWT_HYBRID_PRIVATE_KEY: z.string().optional(),
  RESTIC_JWT_EXPIRES_IN: z
    .string()
    .regex(/^\d+\s*(ms|s|m|h|d|w|y)$/i, 'Expected a duration like "1d", "30m", "3600s"')
    .default('1d')
    .transform((value): StringValue => value as StringValue),

  WEB_BASE_URL: z.url().default('http://localhost:5173'),

  // Shared with yucca-api, which verifies the unsubscribe links this service signs. Marketing
  // campaigns are refused while it is unset.
  EMAIL_UNSUBSCRIBE_SECRET: z.string().default(''),
  EMAIL_POSTAL_ADDRESS: z.string().default(''),
  EMAIL_SCHEDULER_INTERVAL_MS: z.coerce.number().int().min(0).default(30_000),

  FUTO_BACKUPS_BOT_URL: z.string().default(''),
  COLUMBO_URL: z.string().default(''),
  INTERNAL_SECRET: z.string().default(''),

  OIDC_ADMIN_ISSUER: z.url().transform((url) => new URL(url)),
  OIDC_ADMIN_CLIENT_ID: z.string(),
  OIDC_ADMIN_CLIENT_SECRET: z.string(),
  OIDC_ADMIN_ALLOW_INSECURE: z.coerce.boolean().default(false),
  OIDC_ADMIN_REQUIRE_PKCE: z.coerce.boolean().default(true),
  OIDC_ADMIN_REDIRECT_URI: z.string(),
  OIDC_ADMIN_LOGOUT_REDIRECT_URI: z.string(),
  OIDC_ADMIN_SCOPE: z.string().default('openid profile email'),
});

export const adminEnv = schema
  .refine((value) => value.JWT_PRIVATE_KEY || value.JWT_HYBRID_PRIVATE_KEY, {
    message: 'JWT_PRIVATE_KEY or JWT_HYBRID_PRIVATE_KEY is required',
    path: ['JWT_HYBRID_PRIVATE_KEY'],
  })
  .parse(process.env);
