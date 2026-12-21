import { Duration } from 'luxon';
import { z } from 'zod';

const schema = z.object({
  YUCCA_METRICS_WORKER_PORT: z.coerce.number().min(1000),

  RADOS_ACCESS_KEY_ID: z.string().optional(),
  RADOS_SECRET_ACCESS_KEY: z.string().optional(),

  // Must outlast the restic JWT lifetime (JWT_EXPIRES_IN on yucca-api) plus the API token cache TTL: a
  // credential still honoured after the deletion request could otherwise mint a JWT that re-creates a purged bucket.
  ACCOUNT_DELETION_DELAY_HOURS: z.coerce
    .number()
    .default(25)
    .transform((hours) => Duration.fromObject({ hours })),

  // Only used by the integration test harness to reach RGW directly.
  RADOS_ENDPOINT: z
    .url()
    .transform((url) => new URL(url))
    .optional(),
});

export const workerEnv = schema.parse(process.env);
