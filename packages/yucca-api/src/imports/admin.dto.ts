import { singleLineText } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { defaultLimitTB, terabyte } from './policy.js';

const reason = singleLineText.min(1).max(300);
const jobStates = z.enum([
  'queued',
  'preparing',
  'copying',
  'verifying',
  'billing',
  'access',
  'paused',
  'cleanup',
  'ready',
  'cancelled',
  'failed',
]);
export class ImportLimitDto extends createZodDto(
  z
    .object({
      limitTB: z.number(),
      defaultLimitTB: z.number(),
      lastChange: z.object({ staffSub: z.string(), reason: z.string(), at: z.string() }).nullable(),
    })
    .meta({ id: 'ImportLimitDto' }),
) {}
export class ChangeImportLimitDto extends createZodDto(
  z
    .strictObject({
      limitTB: z
        .int()
        .min(defaultLimitTB)
        .max(Math.floor(Number.MAX_SAFE_INTEGER / terabyte)),
      reason,
    })
    .meta({ id: 'ChangeImportLimitDto' }),
) {}
export class ImportControlDto extends createZodDto(
  z
    .strictObject({
      action: z.enum(['pause', 'resume', 'cancel']),
      reason,
    })
    .meta({ id: 'ImportControlDto' }),
) {}
export class ImportEmergencyDto extends createZodDto(z.strictObject({ reason }).meta({ id: 'ImportEmergencyDto' })) {}
export class ImportDrainDto extends createZodDto(
  z.strictObject({ drain: z.boolean(), reason }).meta({ id: 'ImportDrainDto' }),
) {}
export class ImportQueueQueryDto extends createZodDto(
  z
    .object({
      userId: z.uuid().optional(),
      state: jobStates.optional(),
      offset: z.coerce.number().int().nonnegative().max(1_000_000).optional(),
    })
    .meta({ id: 'ImportQueueQueryDto' }),
) {}
export class ImportQueueDto extends createZodDto(
  z
    .object({
      paused: z.boolean(),
      recovering: z.boolean(),
      emergencyStopId: z.uuid().nullable(),
      workerDrain: z.boolean(),
      workerSeenAt: z.string().nullable(),
      cluster: z.string().nullable(),
      nodes: z.array(z.object({ node: z.string(), seenAt: z.string() })),
      counts: z.record(z.string(), z.number()),
      scanning: z.number(),
      hasMore: z.boolean(),
      jobs: z.array(
        z.object({
          id: z.string(),
          userId: z.string(),
          email: z.string(),
          provider: z.string(),
          state: jobStates,
          reason: z.string().nullable(),
          attempts: z.number(),
          node: z.string().nullable(),
          updatedAt: z.string(),
          progressAt: z.string(),
          bytes: z.number(),
          transferred: z.number(),
          count: z.number(),
          cursor: z.number(),
          expiresAt: z.string(),
        }),
      ),
      actions: z.array(
        z.object({
          jobId: z.string().nullable(),
          userId: z.string().nullable(),
          action: z.string(),
          reason: z.string(),
          limitTB: z.number().nullable(),
          staffSub: z.string(),
          at: z.string(),
        }),
      ),
    })
    .meta({ id: 'ImportQueueDto' }),
) {}
