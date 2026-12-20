import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { credentials } from './credentials.js';
export class ImportCredentialsDto extends createZodDto(credentials.meta({ id: 'ImportCredentialsDto' })) {}
export class ScanSourceDto extends createZodDto(
  credentials
    .extend({
      provider: z.enum(['aws', 'b2']),
      region: z.string().regex(/^[a-z]{2}-[a-z]+-\d{1,3}$/),
      bucket: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
      prefix: z
        .string()
        .max(1024)
        .regex(/^[^\r\n\\]*$/),
    })
    .meta({ id: 'ScanSourceDto' }),
) {}
export class ImportSelectionDto extends createZodDto(
  z.strictObject({ selection: z.array(z.uuid()).min(1).max(24) }).meta({ id: 'ImportSelectionDto' }),
) {}
export class StartImportDto extends createZodDto(
  z.strictObject({ quoteId: z.uuid(), paused: z.literal(true) }).meta({ id: 'StartImportDto' }),
) {}
export class ImportPriceDto extends createZodDto(
  z
    .object({
      id: z.string(),
      amount: z.number(),
      currency: z.string(),
      rate: z.string(),
      site: z.string(),
      billingReady: z.boolean(),
      expires: z.number(),
    })
    .meta({ id: 'ImportPriceDto' }),
) {}
export class ImportIdDto extends createZodDto(z.object({ id: z.string() }).meta({ id: 'ImportIdDto' })) {}
const item = z.object({
  id: z.string(),
  prefix: z.string(),
  bytes: z.number(),
  count: z.number(),
  snapshots: z.number(),
  reason: z.string(),
});
const job = z.object({
  id: z.string(),
  candidateId: z.string(),
  name: z.string(),
  state: z.string(),
  reason: z.string().nullable(),
  transferred: z.number(),
  updatedAt: z.string(),
});
export class ImportsDto extends createZodDto(
  z
    .object({
      limitTB: z.number(),
      draining: z.boolean(),
      scans: z.array(
        z.object({
          id: z.string(),
          provider: z.string(),
          region: z.string(),
          bucket: z.string(),
          prefix: z.string(),
          state: z.string(),
          reason: z.string().nullable(),
          expiresAt: z.string(),
          partial: z.boolean(),
          items: z.array(item),
          jobs: z.array(job),
        }),
      ),
    })
    .meta({ id: 'ImportsDto' }),
) {}
