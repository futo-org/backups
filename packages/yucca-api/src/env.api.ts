import { Duration } from 'luxon';
import { duration, jwtKeys } from 'src/env.js';
import { z } from 'zod';

const schema = z
  .object({
    YUCCA_API_PORT: z.coerce.number().min(1000),

    JWT_EXPIRES_IN: duration('1d'),

    // How long a replica trusts a cached token lookup; a token revoked on another replica works until then.
    API_TOKEN_CACHE_TTL: z.coerce
      .number()
      .default(30)
      .transform((seconds) => Duration.fromObject({ seconds })),

    INTERNAL_SECRET: z.string().default(''),
    SUPPORT_LOGS_URL: z.url().or(z.literal('')).default(''),

    SPEED_TEST_URL: z.url().or(z.literal('')).default(''),
    // Per site and direction. Zero switches speed tests off.
    SPEED_TEST_MAX_CONCURRENT: z.coerce.number().int().min(0).default(1),
    SPEED_TEST_MAX_BITS_PER_SECOND: z.coerce.number().int().min(1_000_000).default(10_000_000_000),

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

    API_ROOT: z.string().default('http://localhost:3020/api'),

    // whsec_… signing secret of the Resend webhook that reports bounces and spam complaints.
    RESEND_WEBHOOK_SECRET: z.string().default(''),
  })
  .and(jwtKeys);

export const apiEnv = schema.parse(process.env);
