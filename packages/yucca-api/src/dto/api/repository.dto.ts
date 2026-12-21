import { isoDatetimeToDate, singleLineText } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { BackupStatusSchema } from './metrics.dto.js';

const RepositoryNameSchema = singleLineText.max(255);

const RepositorySchema = z
  .object({
    id: z.string(),
    worm: z.boolean(),
    name: z.string(),
    siteCode: z.string().nullable().describe('Stable internal site code the repository lives in'),
    storageClusterCode: z.string().nullable().describe('Stable, globally unique internal storage cluster code'),
    connectionId: z.string(),
    connectionType: z.string(),
  })
  .meta({ id: 'RepositoryDto' });

export const RepositoryMetricsSchema = z
  .object({
    sizeBytes: z.number(),
    lastStarted: isoDatetimeToDate.nullable().optional(),
    lastBackup: isoDatetimeToDate.nullable().optional(),
    lastSuccessfulBackup: isoDatetimeToDate.nullable().optional(),
    lastBackupStatus: BackupStatusSchema.exclude(['Skipped'])
      .meta({ id: 'RepositoryBackupStatus' })
      .nullable()
      .optional(),
    lastBackupDuration: z.number().nullable().optional(),
  })
  .meta({ id: 'RepositoryMetricsDto' });

export const RepositoryMeterSchema = z
  .object({
    sizeBytes: z.number(),
    objectCount: z.number(),
    lastUpdated: isoDatetimeToDate.nullable(),
  })
  .meta({ id: 'RepositoryMeterDto' });

const RepositoryScheduleStatusSchema = z
  .object({
    paused: z.boolean(),
    overdueSince: isoDatetimeToDate
      .nullable()
      .describe('When a successful backup was due by, while none has finished since.'),
  })
  .meta({ id: 'RepositoryScheduleStatusDto' });

const RepositoryWithMetricsSchema = RepositorySchema.extend({
  metrics: RepositoryMetricsSchema,
  meter: RepositoryMeterSchema.optional(),
  schedule: RepositoryScheduleStatusSchema.nullable().describe('Null until the client reports its backup schedule.'),
}).meta({ id: 'RepositoryWithMetricsDto' });

const RepositoryCreateRequestSchema = z
  .object({
    name: RepositoryNameSchema,
    worm: z.boolean(),
    site: z.string().optional().describe('Internal site code from /meta; defaults to default_site'),
  })
  .meta({ id: 'RepositoryCreateRequestDto' });

const RepositoryUpdateRequestSchema = z
  .object({
    name: RepositoryNameSchema.optional(),
    worm: z.boolean().optional(),
  })
  .meta({ id: 'RepositoryUpdateRequestDto' });

const RepositoryCreateResponseSchema = z
  .object({ repository: RepositoryWithMetricsSchema })
  .meta({ id: 'RepositoryCreateResponseDto' });

const RepositoryGetResponseSchema = z
  .object({ repository: RepositoryWithMetricsSchema })
  .meta({ id: 'RepositoryGetResponseDto' });

const RepositoryListResponseSchema = z
  .object({ repositories: z.array(RepositoryWithMetricsSchema) })
  .meta({ id: 'RepositoryListResponseDto' });

const RepositoryUpdateResponseSchema = z
  .object({ repository: RepositoryWithMetricsSchema })
  .meta({ id: 'RepositoryUpdateResponseDto' });

const RepositoryCreateResticUrlSchema = z.object({ url: z.string() }).meta({ id: 'RepositoryCreateResticUrlDto' });

export class RepositoryDto extends createZodDto(RepositorySchema) {}
export class RepositoryMetricsDto extends createZodDto(RepositoryMetricsSchema) {}
export class RepositoryMeterDto extends createZodDto(RepositoryMeterSchema) {}
export class RepositoryWithMetricsDto extends createZodDto(RepositoryWithMetricsSchema) {}
export class RepositoryCreateRequestDto extends createZodDto(RepositoryCreateRequestSchema) {}
export class RepositoryCreateResponseDto extends createZodDto(RepositoryCreateResponseSchema) {}
export class RepositoryGetResponseDto extends createZodDto(RepositoryGetResponseSchema) {}
export class RepositoryListResponseDto extends createZodDto(RepositoryListResponseSchema) {}
export class RepositoryUpdateRequestDto extends createZodDto(RepositoryUpdateRequestSchema) {}
export class RepositoryUpdateResponseDto extends createZodDto(RepositoryUpdateResponseSchema) {}
export class RepositoryCreateResticUrlDto extends createZodDto(RepositoryCreateResticUrlSchema) {}
