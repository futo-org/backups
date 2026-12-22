import { isoDatetimeToDate } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { SpeedTestDirection, SpeedTestRefusalReason, SpeedTestState, SpeedTestTrigger } from 'src/enum.js';
import { z } from 'zod';

const MAX_STAGES = 8;

const DirectionSchema = z.enum(SpeedTestDirection).meta({ id: 'SpeedTestDirection' });
const TriggerSchema = z.enum(SpeedTestTrigger).meta({ id: 'SpeedTestTrigger' });
const StateSchema = z.enum(SpeedTestState).meta({ id: 'SpeedTestState' });
const RefusalReasonSchema = z.enum(SpeedTestRefusalReason).meta({ id: 'SpeedTestRefusalReason' });

const SpeedTestStageResultSchema = z
  .object({
    connections: z.int().min(1),
    openedConnections: z.int().min(0),
    bitsPerSecond: z.int().min(0),
    capped: z.boolean().describe('Whether the speed reached the limit, so the real one may be higher'),
    samples: z.array(z.int().min(0)).max(60).describe('Bits per second, one for each measured second'),
  })
  .meta({ id: 'SpeedTestStageResultDto' });

const SpeedTestMeasurementSchema = z
  .object({
    rttMs: z.number().min(0).nullable().describe('The lowest round trip time before the transfer started'),
    jitterMs: z.number().min(0).nullable().describe('The average change from one round trip time to the next'),
    loadedRttMs: z.number().min(0).nullable().describe('The median round trip time while the transfer ran'),
    maxBitsPerSecond: z.int().min(1).describe('The speed limit this direction ran under'),
    stages: z.array(SpeedTestStageResultSchema).min(1).max(MAX_STAGES),
  })
  .meta({ id: 'SpeedTestMeasurementDto' });

const SpeedTestResultSchema = z
  .object({
    id: z.uuid(),
    createdAt: isoDatetimeToDate,
    trigger: TriggerSchema,
    siteCode: z.string(),
    connectionId: z.uuid().nullable(),
    connections: z.int().describe('The connection setting in use when the test ran'),
    hostApp: z.string().nullable(),
    hostVersion: z.string().nullable(),
    sdkVersion: z.string().nullable(),
    os: z.string().nullable(),
    upload: SpeedTestMeasurementSchema,
    download: SpeedTestMeasurementSchema.nullable().describe('Null when the test stopped before the download finished'),
  })
  .meta({ id: 'SpeedTestResultDto' });

const SpeedTestRunSchema = z
  .object({
    token: z.string().describe('Bearer token for the speed-test service, good for this direction only'),
    url: z.url(),
    expiresAt: isoDatetimeToDate.describe('When the place is given to someone else unless the test has started'),
    maxBitsPerSecond: z.int(),
    stages: z.array(
      z.object({ connections: z.int(), durationMs: z.int(), warmupMs: z.int() }).meta({ id: 'SpeedTestStageDto' }),
    ),
  })
  .meta({ id: 'SpeedTestRunDto' });

const SpeedTestSchema = z
  .object({
    id: z.uuid(),
    direction: DirectionSchema,
    state: StateSchema,
    position: z.int().nullable().describe('Place in the queue; 1 is next'),
    estimatedWaitSeconds: z.int().nullable(),
    pollAfterSeconds: z.int(),
    run: SpeedTestRunSchema.nullable().describe('Set while the test is ready to start'),
    result: SpeedTestResultSchema.nullable(),
  })
  .meta({ id: 'SpeedTestDto' });

const SpeedTestCreateRequestSchema = z
  .object({
    trigger: TriggerSchema,
    connections: z.int().min(1).max(1024).describe('The connection setting backups use on this machine'),
  })
  .meta({ id: 'SpeedTestCreateRequestDto' });

const SpeedTestListSchema = z.object({ results: z.array(SpeedTestResultSchema) }).meta({ id: 'SpeedTestListDto' });

const SpeedTestRefusalSchema = z
  .object({
    statusCode: z.int(),
    message: z.string(),
    reason: RefusalReasonSchema,
    retryAfterSeconds: z.int().nullable(),
  })
  .meta({ id: 'SpeedTestRefusalDto' });

const SpeedTestStartRequestSchema = z.object({ direction: DirectionSchema });

const SpeedTestFinishRequestSchema = z
  .object({ direction: DirectionSchema, completed: z.boolean(), result: SpeedTestMeasurementSchema.optional() })
  .refine(({ completed, result }) => completed === (result !== undefined), {
    message: 'A completed test needs a result, and only a completed test has one',
    path: ['result'],
  });

export class SpeedTestDto extends createZodDto(SpeedTestSchema, { codec: true }) {}
export class SpeedTestResultDto extends createZodDto(SpeedTestResultSchema, { codec: true }) {}
export class SpeedTestListDto extends createZodDto(SpeedTestListSchema, { codec: true }) {}
export class SpeedTestCreateRequestDto extends createZodDto(SpeedTestCreateRequestSchema) {}
export class SpeedTestRefusalDto extends createZodDto(SpeedTestRefusalSchema) {}
export class SpeedTestStartRequestDto extends createZodDto(SpeedTestStartRequestSchema) {}
export class SpeedTestFinishRequestDto extends createZodDto(SpeedTestFinishRequestSchema) {}
