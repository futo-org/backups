import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const UserStatsSchema = z
  .object({
    total: z.number(),
    disabled: z.number(),
    createdLastWeek: z.number(),
    createdLastMonth: z.number(),
  })
  .meta({ id: 'UserStatsDto' });

const RepositoryTypeStatsSchema = z
  .object({
    connectionType: z.string(),
    count: z.number(),
    sizeBytes: z.number(),
  })
  .meta({ id: 'RepositoryTypeStatsDto' });

const RepositoryStatsSchema = z
  .object({
    total: z.number(),
    sizeBytes: z.number(),
    byConnectionType: z.array(RepositoryTypeStatsSchema),
    siteCodes: z.array(z.string()),
  })
  .meta({ id: 'RepositoryStatsDto' });

const StatsResponseSchema = z
  .object({
    users: UserStatsSchema,
    repositories: RepositoryStatsSchema,
  })
  .meta({ id: 'StatsResponseDto' });

export class StatsResponseDto extends createZodDto(StatsResponseSchema) {}
