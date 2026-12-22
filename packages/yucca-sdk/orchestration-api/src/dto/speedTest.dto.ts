import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  SpeedTestBlocker,
  SpeedTestDirection,
  SpeedTestImageTheme,
  SpeedTestReason,
  SpeedTestState,
  SpeedTestTrigger,
} from '../enum.js';

const TriggerSchema = z.enum(SpeedTestTrigger).meta({ id: 'SpeedTestTrigger' });
export const SpeedTestDirectionSchema = z.enum(SpeedTestDirection).meta({ id: 'SpeedTestDirection' });
export const SpeedTestReasonSchema = z.enum(SpeedTestReason).meta({ id: 'SpeedTestReason' });

export const SpeedTestStageSchema = z
  .object({
    connections: z.int().min(1),
    openedConnections: z.int().min(0).describe('Most requests seen in parallel while the stage ran'),
    bitsPerSecond: z.int().min(0),
    capped: z.boolean().describe('Whether the speed reached the limit, so the real one may be higher'),
  })
  .meta({ id: 'SpeedTestStageDto' });

const SpeedTestStagesSchema = z
  .object({
    maxBitsPerSecond: z.int().min(1).describe('The speed limit this direction ran under'),
    stages: z.array(SpeedTestStageSchema),
  })
  .meta({ id: 'SpeedTestStagesDto' });

const SpeedTestMeasurementSchema = z
  .object({
    rttMs: z
      .number()
      .min(0)
      .nullable()
      .meta({ format: 'double', description: 'The lowest round trip time before the transfer started' }),
    jitterMs: z
      .number()
      .min(0)
      .nullable()
      .meta({ format: 'double', description: 'The average change from one round trip time to the next' }),
    loadedRttMs: z
      .number()
      .min(0)
      .nullable()
      .meta({ format: 'double', description: 'The median round trip time while the transfer ran' }),
    maxBitsPerSecond: z.int().min(1).describe('The speed limit this direction ran under'),
    stages: z.array(
      SpeedTestStageSchema.extend({
        samples: z.array(z.int().min(0)).describe('Bits per second, one for each measured second'),
      }).meta({ id: 'SpeedTestStageResultDto' }),
    ),
  })
  .meta({ id: 'SpeedTestMeasurementDto' });

export const SpeedTestResultSchema = z
  .object({
    id: z.string(),
    createdAt: z.string(),
    trigger: TriggerSchema,
    siteCode: z.string(),
    connectionId: z.string().nullable(),
    connections: z.int().describe('The connection setting in use when the test ran'),
    hostApp: z.string().nullable(),
    hostVersion: z.string().nullable(),
    sdkVersion: z.string().nullable(),
    os: z.string().nullable(),
    upload: SpeedTestMeasurementSchema,
    download: SpeedTestMeasurementSchema.nullable().describe('Null when the test stopped before the download finished'),
  })
  .meta({ id: 'SpeedTestResultDto' });

const SpeedTestLiveSchema = z
  .object({
    connections: z.int(),
    bitsPerSecond: z.int().min(0),
    elapsedMs: z.int().min(0),
    totalMs: z.int().min(0),
  })
  .meta({ id: 'SpeedTestLiveDto' });

const SpeedTestSchema = z
  .object({
    id: z.string(),
    state: z.enum(SpeedTestState).meta({ id: 'SpeedTestState' }),
    direction: SpeedTestDirectionSchema.nullable(),
    position: z.int().nullable().describe('Place in the queue while waiting; 1 is next'),
    estimatedWaitSeconds: z.int().nullable(),
    live: SpeedTestLiveSchema.nullable().describe('Current speed while running'),
    upload: SpeedTestStagesSchema.nullable().describe('Set once the upload has been measured'),
    download: SpeedTestStagesSchema.nullable().describe('Set once the download has been measured'),
    result: SpeedTestResultSchema.nullable(),
    reason: SpeedTestReasonSchema.nullable().describe(
      'Why the test failed or was stopped, null when a user stopped it',
    ),
    message: z.string().nullable(),
    retryAfterSeconds: z.int().nullable(),
  })
  .meta({ id: 'SpeedTestDto' });

const SpeedTestStatusResponseSchema = z
  .object({
    available: z
      .boolean()
      .describe(
        'Whether a FUTO Backups account with the speed-test feature is connected and restic-proxy is installed',
      ),
    blockedBy: z
      .enum(SpeedTestBlocker)
      .meta({ id: 'SpeedTestBlocker' })
      .nullable()
      .describe('The kind of job that is queued or running, which a test must not run beside'),
    connections: z.int().describe('Connections backups to FUTO Backups use now'),
    test: SpeedTestSchema.nullable().describe('The current test, or the last one if it ended recently'),
  })
  .meta({ id: 'SpeedTestStatusResponseDto' });

const SpeedTestListResponseSchema = z
  .object({ results: z.array(SpeedTestResultSchema) })
  .meta({ id: 'SpeedTestListResponseDto' });

const SpeedTestImageRequestSchema = z
  .object({
    theme: z.enum(SpeedTestImageTheme).meta({ id: 'SpeedTestImageTheme' }).default(SpeedTestImageTheme.Dark),
  })
  .meta({ id: 'SpeedTestImageRequestDto' });

export class SpeedTestResultDto extends createZodDto(SpeedTestResultSchema) {}
export class SpeedTestDto extends createZodDto(SpeedTestSchema) {}
export class SpeedTestStatusResponseDto extends createZodDto(SpeedTestStatusResponseSchema) {}
export class SpeedTestListResponseDto extends createZodDto(SpeedTestListResponseSchema) {}
export class SpeedTestImageRequestDto extends createZodDto(SpeedTestImageRequestSchema) {}
