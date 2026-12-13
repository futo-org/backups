import { duration, jwtKeys } from 'src/env.js';
import { z } from 'zod';

const schema = z
  .object({
    YUCCA_ADMIN_API_PORT: z.coerce.number().min(1000),

    JWT_EXPIRES_IN: duration('24h'),

    RESTIC_JWT_PRIVATE_KEY: z.string().optional(),
    RESTIC_JWT_HYBRID_PRIVATE_KEY: z.string().optional(),
    RESTIC_JWT_EXPIRES_IN: duration('1d'),

    FUTO_BACKUPS_BOT_URL: z.string().default(''),
    COLUMBO_URL: z.string().default(''),
    INTERNAL_SECRET: z.string().default(''),
    BILLING_ADMIN_INTERNAL_SECRET: z.string().default(''),
    YUCCA_API_INTERNAL_URL: z.url().or(z.literal('')).default(''),

    OIDC_ADMIN_ISSUER: z.url().transform((url) => new URL(url)),
    OIDC_ADMIN_CLIENT_ID: z.string(),
    OIDC_ADMIN_CLIENT_SECRET: z.string(),
    OIDC_ADMIN_ALLOW_INSECURE: z.coerce.boolean().default(false),
    OIDC_ADMIN_REQUIRE_PKCE: z.coerce.boolean().default(true),
    OIDC_ADMIN_REDIRECT_URI: z.string(),
    OIDC_ADMIN_LOGOUT_REDIRECT_URI: z.string(),
    OIDC_ADMIN_SCOPE: z.string().default('openid profile email'),
  })
  .and(jwtKeys);

export const adminEnv = schema.parse(process.env);
