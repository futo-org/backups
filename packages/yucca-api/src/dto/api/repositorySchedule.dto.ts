import { SECONDS_PER_DAY } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { isValidSchedule } from 'src/utils/backupSchedule.js';
import { z } from 'zod';

const BackupScheduleSchema = z
  .object({
    cron: z.string().max(255).describe('Cron expression, with an optional leading seconds field.'),
    timezone: z.string().max(64).describe('IANA time zone the cron expression is evaluated in.'),
  })
  .refine(isValidSchedule, { message: 'Invalid cron expression or time zone', path: ['cron'] })
  .meta({ id: 'BackupScheduleDto' });

const RepositoryScheduleRequestSchema = z
  .object({
    schedules: z.array(BackupScheduleSchema).max(32).describe('Empty when backups only run manually.'),
    paused: z.boolean(),
    graceSeconds: z
      .int()
      .min(0)
      .max(30 * SECONDS_PER_DAY)
      .default(0)
      .describe('How long the client may hold a scheduled run back, such as while waiting for power or Wi-Fi.'),
  })
  .meta({ id: 'RepositoryScheduleRequestDto' });

export class RepositoryScheduleRequestDto extends createZodDto(RepositoryScheduleRequestSchema) {}
