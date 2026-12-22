import { z } from 'zod';

const schema = z.object({
  YUCCA_METRICS_WORKER_PORT: z.coerce.number().min(1000),

  GEOIP_PATH: z.string().default('/etc/yucca/geoip'),

  RADOS_ACCESS_KEY_ID: z.string().optional(),
  RADOS_SECRET_ACCESS_KEY: z.string().optional(),

  // Only used by the integration test harness to reach RGW directly.
  RADOS_ENDPOINT: z
    .url()
    .transform((url) => new URL(url))
    .optional(),
});

export const workerEnv = schema.parse(process.env);
