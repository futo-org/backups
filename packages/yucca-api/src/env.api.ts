import { Duration } from 'luxon';
import type { StringValue } from 'ms';
import { z } from 'zod';

const schema = z
  .object({
    YUCCA_API_PORT: z.coerce.number().min(1000),

    JWT_PRIVATE_KEY: z.string().optional(),
    JWT_HYBRID_PRIVATE_KEY: z.string().optional(),
    JWT_EXPIRES_IN: z
      .string()
      .regex(/^\d+\s*(ms|s|m|h|d|w|y)$/i, 'Expected a duration like "1d", "30m", "3600s"')
      .default('1d')
      .transform((value): StringValue => value as StringValue),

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

    API_ROOT: z.string().default('http://localhost:3020/api'),

    // Shared with yucca-admin-api, which signs the unsubscribe links in marketing campaigns.
    EMAIL_UNSUBSCRIBE_SECRET: z.string().default(''),
    // whsec_… signing secret of the Resend webhook that reports bounces and spam complaints.
    RESEND_WEBHOOK_SECRET: z.string().default(''),
  })
  .refine((value) => value.JWT_PRIVATE_KEY || value.JWT_HYBRID_PRIVATE_KEY, {
    message: 'JWT_PRIVATE_KEY or JWT_HYBRID_PRIVATE_KEY is required',
    path: ['JWT_HYBRID_PRIVATE_KEY'],
  });

export const apiEnv = schema.parse(process.env);
