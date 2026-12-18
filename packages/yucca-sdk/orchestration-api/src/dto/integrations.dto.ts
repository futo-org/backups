import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { BackendSchema } from './backend.dto.js';
import { JobSchema } from './job.dto.js';
import { LocalRepositorySchema, RetentionPolicySchema } from './repository.dto.js';
import { ScheduleSchema } from './schedule.dto.js';

const LibrariesSchema = z
  .array(z.string())
  .describe(
    'IDs of the external libraries to back up. Use ["all"] to back up every library, including ones added later.',
  );

const ImmichLibrarySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    importPaths: z.array(z.string()),
    exclusionPatterns: z.array(z.string()),
  })
  .meta({ id: 'ImmichLibraryDto' });

const ImmichStateSchema = z
  .object({
    dataPath: z.string(),
    dataFolders: z.array(z.string()),
    libraries: z.array(ImmichLibrarySchema),
  })
  .meta({ id: 'ImmichStateDto' });

const ImmichIntegrationConfigurationSchema = z
  .object({
    dataFolders: z.array(z.string()),
    backupConfiguration: z.boolean(),
    libraries: LibrariesSchema,
  })
  .meta({ id: 'ImmichIntegrationConfigurationDto' });

const ImmichIntegrationSchema = z
  .object({
    id: z.string(),
    scheduleId: z.string(),
    configuration: ImmichIntegrationConfigurationSchema,
  })
  .meta({ id: 'ImmichIntegrationDto' });

const IntegrationsResponseSchema = z
  .object({
    immichState: ImmichStateSchema.optional(),
    immichIntegration: ImmichIntegrationSchema.optional(),
  })
  .meta({ id: 'IntegrationsResponseDto' });

const ImmichDatabaseDumpConfigSchema = z
  .object({
    enabled: z.boolean(),
    keepLastAmount: z.int().min(1),
  })
  .meta({ id: 'ImmichDatabaseDumpConfigDto' });

const ImmichBackupStatusSchema = z
  .object({
    integration: ImmichIntegrationSchema.optional(),
    repository: LocalRepositorySchema.optional(),
    backend: BackendSchema.optional(),
    schedule: ScheduleSchema.optional(),
    latestBackupJob: JobSchema.optional(),
    databaseDump: ImmichDatabaseDumpConfigSchema.optional(),
    databaseDumpWarningIgnored: z.boolean().optional(),
    databaseDumpWarningEnabled: z.boolean().optional(),
    resticAvailable: z.boolean(),
  })
  .meta({ id: 'ImmichBackupStatusDto' });

const ConfigureImmichIntegrationRequestSchema = z
  .object({
    name: z.string(),
    worm: z.boolean(),
    cron: z.string(),
    dataFolders: z.array(z.string()),
    backupConfiguration: z.boolean(),
    libraries: LibrariesSchema,
    retentionPolicy: RetentionPolicySchema.nullable().optional(),
    paused: z.boolean().optional(),
    repositoryId: z.string().optional(),
    backendId: z.string().optional(),
  })
  .meta({ id: 'ConfigureImmichIntegrationRequestDto' });

const ConfigureImmichIntegrationResponseSchema = z
  .object({
    repositoryId: z.string(),
  })
  .meta({ id: 'ConfigureImmichIntegrationResponseDto' });

const ConfigureImmichDatabaseDumpRequestSchema = ImmichDatabaseDumpConfigSchema.partial().meta({
  id: 'ConfigureImmichDatabaseDumpRequestDto',
});

const ImmichRollbackRequestSchema = z
  .object({
    repositoryId: z.string(),
    snapshotId: z.string(),
    backupFileName: z.string().optional(),
  })
  .meta({ id: 'ImmichRollbackRequestDto' });

export class ImmichLibraryDto extends createZodDto(ImmichLibrarySchema) {}
export class ImmichStateDto extends createZodDto(ImmichStateSchema) {}
export class ImmichIntegrationConfigurationDto extends createZodDto(ImmichIntegrationConfigurationSchema) {}
export class ImmichIntegrationDto extends createZodDto(ImmichIntegrationSchema) {}
export class IntegrationsResponseDto extends createZodDto(IntegrationsResponseSchema) {}
export class ImmichBackupStatusDto extends createZodDto(ImmichBackupStatusSchema) {}
export class ConfigureImmichIntegrationRequestDto extends createZodDto(ConfigureImmichIntegrationRequestSchema) {}
export class ConfigureImmichIntegrationResponseDto extends createZodDto(ConfigureImmichIntegrationResponseSchema) {}
export class ImmichDatabaseDumpConfigDto extends createZodDto(ImmichDatabaseDumpConfigSchema) {}
export class ConfigureImmichDatabaseDumpRequestDto extends createZodDto(ConfigureImmichDatabaseDumpRequestSchema) {}
export class ImmichRollbackRequestDto extends createZodDto(ImmichRollbackRequestSchema) {}
