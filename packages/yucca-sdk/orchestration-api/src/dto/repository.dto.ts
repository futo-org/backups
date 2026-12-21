import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { RepositoryUnreadableReason } from '../enum.js';
import { BackendTypeSchema } from './backend.dto.js';
import { JobProgressSchema } from './job.dto.js';

const BackupStatusSchema = z
  .enum(['incomplete', 'complete', 'warn', 'failed', 'cancelled'])
  .meta({ id: 'BackupStatus' });

export const RetentionPolicySchema = z
  .object({
    keepLast: z.int().optional(),
    keepWithin: z.string().optional(),
    keepWithinHourly: z.string().optional(),
    keepWithinDaily: z.string().optional(),
    keepWithinWeekly: z.string().optional(),
    keepWithinMonthly: z.string().optional(),
    keepWithinYearly: z.string().optional(),
  })
  .meta({ id: 'RetentionPolicyDto' });

const RepositorySchema = z
  .object({
    id: z.string(),
    worm: z.boolean(),
    name: z.string(),
    siteCode: z.string().nullable(),
    storageClusterCode: z.string().nullable(),
    connectionType: z.string().optional().describe('Type of the connection that owns the repository on FUTO Backups'),
  })
  .meta({ id: 'RepositoryDto' });

const RepositoryMetricsSchema = z
  .object({
    lastStarted: z.string().nullable().optional(),
    lastBackup: z.string().nullable().optional(),
    lastSuccessfulBackup: z.string().nullable().optional(),
    lastBackupStatus: BackupStatusSchema.nullable().optional(),
    lastBackupDuration: z.int().nullable().optional(),
    sizeBytes: z.int(),
  })
  .meta({ id: 'RepositoryMetricsDto' });

const RepositoryMeterSchema = z
  .object({
    sizeBytes: z.int(),
    objectCount: z.int(),
    lastUpdated: z.string().nullable().optional(),
  })
  .meta({ id: 'RepositoryMeterDto' });

const RepositoryWithMetricsSchema = RepositorySchema.extend({
  metrics: RepositoryMetricsSchema,
  meter: RepositoryMeterSchema.optional(),
}).meta({ id: 'RepositoryWithMetricsDto' });

const BackupRunSchema = z
  .object({
    jobId: z.string().optional(),
    status: BackupStatusSchema.or(z.literal('unknown')),
    at: z.string(),
    duration: z.int().optional(),
  })
  .meta({ id: 'BackupRunDto' });

const RepositoryBackupStateSchema = z
  .object({
    state: z
      .enum(['running', 'queued', 'incomplete', 'complete', 'warn', 'failed', 'cancelled', 'unknown', 'never'])
      .meta({ id: 'BackupStateKind' }),
    jobId: z.string().optional().describe('The queued or running backup job'),
    since: z.string().optional().describe('When the queued or running backup job was queued or started'),
    progress: JobProgressSchema.optional(),
    lastSuccessfulBackup: z.string().optional(),
    last: BackupRunSchema.optional().describe('The most recent finished backup, also while another one runs'),
  })
  .meta({ id: 'RepositoryBackupStateDto' });

const RepositoryBackendSchema = z
  .object({
    id: z.string(),
    type: BackendTypeSchema,
    online: z.boolean(),
  })
  .meta({ id: 'RepositoryBackendDto' });

const RepositoryBackendsSchema = z
  .object({
    primary: RepositoryBackendSchema,
    secondary: z.array(RepositoryBackendSchema),
  })
  .meta({ id: 'RepositoryBackendsDto' });

const RepositoryExcludeFields = {
  excludePaths: z.array(z.string()).optional().describe('Files and folders left out of the backup'),
  excludePatterns: z
    .array(z.string())
    .optional()
    .describe('Glob patterns matched against absolute paths; a bare name matches at any depth'),
};

const RepositoryConfigurationSchema = z
  .object({
    paths: z.array(z.string()),
    ...RepositoryExcludeFields,
    retentionPolicy: RetentionPolicySchema.nullable().optional(),
    restoreOnly: z.boolean().describe('Whether this server only restores from the repository and never backs up to it'),
  })
  .meta({ id: 'RepositoryConfigurationDto' });

export const LocalRepositorySchema = RepositoryWithMetricsSchema.extend({
  backends: RepositoryBackendsSchema.optional(),
  configuration: RepositoryConfigurationSchema.optional(),
  backupState: RepositoryBackupStateSchema.optional(),
}).meta({ id: 'LocalRepositoryDto' });

const RepositoryCreateRequestSchema = z
  .object({
    name: z.string(),
    worm: z.boolean(),
    site: z.string().optional().describe('Internal site code from environment metadata'),
    paths: z.array(z.string()).optional(),
    ...RepositoryExcludeFields,
    retentionPolicy: RetentionPolicySchema.nullable().optional(),
  })
  .meta({ id: 'RepositoryCreateRequestDto' });

const RepositoryCreateResponseSchema = z
  .object({ repository: LocalRepositorySchema })
  .meta({ id: 'RepositoryCreateResponseDto' });

const RepositoryPrimaryBackendReconfigureRequestSchema = z
  .object({ backendId: z.string() })
  .meta({ id: 'RepositoryPrimaryBackendReconfigureRequestDto' });

const RepositoryUpdateRequestSchema = z
  .object({
    name: z.string().optional(),
    worm: z.boolean().optional(),
    paths: z.array(z.string()).optional(),
    ...RepositoryExcludeFields,
    retentionPolicy: RetentionPolicySchema.nullable().optional(),
    restoreOnly: z.boolean().optional(),
  })
  .meta({ id: 'RepositoryUpdateRequestDto' });

const RepositoryUpdateResponseSchema = z
  .object({ repository: LocalRepositorySchema })
  .meta({ id: 'RepositoryUpdateResponseDto' });

const RepositoryListResponseSchema = z
  .object({ repositories: z.array(LocalRepositorySchema) })
  .meta({ id: 'RepositoryListResponseDto' });

const RepositoryCheckImportResponseSchema = z
  .object({
    readable: z.boolean(),
    reason: z.enum(RepositoryUnreadableReason).meta({ id: 'RepositoryUnreadableReason' }).optional(),
  })
  .meta({ id: 'RepositoryCheckImportResponseDto' });

const RepositoryImportRequestSchema = z
  .object({
    key: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Key of a repository created elsewhere: the recovery key of the FUTO Backups instance that created it, or its restic password. Omit for repositories created with the recovery key of this instance.',
      ),
    restoreOnly: z.boolean().optional().describe('Only restore from the repository, never back up to it'),
  })
  .default({})
  .meta({ id: 'RepositoryImportRequestDto' });

const RepositorySyncDeletionResponseSchema = z
  .object({ deleted: z.boolean().describe('Whether the repository was deleted remotely and removed from this server') })
  .meta({ id: 'RepositorySyncDeletionResponseDto' });

const SnapshotSummarySchema = z
  .object({
    filesNew: z.int(),
    filesChanged: z.int(),
    filesUnmodified: z.int(),
    totalFiles: z.int(),
    totalBytes: z.int(),
    dataAdded: z.int(),
  })
  .meta({ id: 'SnapshotSummaryDto' });

const SnapshotSchema = z
  .object({
    id: z.string(),
    time: z.string(),
    paths: z.array(z.string()),
    tags: z.array(z.string()).optional(),
    summary: SnapshotSummarySchema.optional(),
  })
  .meta({ id: 'SnapshotDto' });

const ListSnapshotsResponseSchema = z
  .object({ snapshots: z.array(SnapshotSchema) })
  .meta({ id: 'ListSnapshotsResponseDto' });

const GetSnapshotResponseSchema = z.object({ snapshot: SnapshotSchema }).meta({ id: 'GetSnapshotResponseDto' });

const RepositorySnapshotRestoreRequestSchema = z
  .object({
    target: z.string().optional(),
    include: z.array(z.string()).optional(),
  })
  .meta({ id: 'RepositorySnapshotRestoreRequestDto' });

const RepositorySnapshotRestoreFromPointRequestSchema = z
  .object({
    yuccaConfig: z.string().optional(),
    include: z.array(z.string()).optional(),
  })
  .meta({ id: 'RepositorySnapshotRestoreFromPointRequestDto' });

const JobResponseSchema = z.object({ jobId: z.string() }).meta({ id: 'JobResponseDto' });

const InspectedLocalRepositorySchema = LocalRepositorySchema.extend({
  snapshots: z.array(SnapshotSchema).optional(),
}).meta({ id: 'InspectedLocalRepositoryDto' });

const RepositoryInspectResponseSchema = z
  .object({ repositories: z.array(InspectedLocalRepositorySchema) })
  .meta({ id: 'RepositoryInspectResponseDto' });

export class RetentionPolicyDto extends createZodDto(RetentionPolicySchema) {}
export class RepositoryDto extends createZodDto(RepositorySchema) {}
export class RepositoryMetricsDto extends createZodDto(RepositoryMetricsSchema) {}
export class RepositoryMeterDto extends createZodDto(RepositoryMeterSchema) {}
export class RepositoryWithMetricsDto extends createZodDto(RepositoryWithMetricsSchema) {}
export class BackupRunDto extends createZodDto(BackupRunSchema) {}
export class RepositoryBackupStateDto extends createZodDto(RepositoryBackupStateSchema) {}
export class RepositoryBackendDto extends createZodDto(RepositoryBackendSchema) {}
export class RepositoryBackendsDto extends createZodDto(RepositoryBackendsSchema) {}
export class RepositoryConfigurationDto extends createZodDto(RepositoryConfigurationSchema) {}
export class LocalRepositoryDto extends createZodDto(LocalRepositorySchema) {}
export class RepositoryCreateRequestDto extends createZodDto(RepositoryCreateRequestSchema) {}
export class RepositoryCreateResponseDto extends createZodDto(RepositoryCreateResponseSchema) {}
export class RepositoryPrimaryBackendReconfigureRequestDto extends createZodDto(
  RepositoryPrimaryBackendReconfigureRequestSchema,
) {}
export class RepositoryUpdateRequestDto extends createZodDto(RepositoryUpdateRequestSchema) {}
export class RepositoryUpdateResponseDto extends createZodDto(RepositoryUpdateResponseSchema) {}
export class RepositoryListResponseDto extends createZodDto(RepositoryListResponseSchema) {}
export class RepositoryCheckImportResponseDto extends createZodDto(RepositoryCheckImportResponseSchema) {}
export class RepositoryImportRequestDto extends createZodDto(RepositoryImportRequestSchema) {}
export class RepositorySyncDeletionResponseDto extends createZodDto(RepositorySyncDeletionResponseSchema) {}
export class SnapshotSummaryDto extends createZodDto(SnapshotSummarySchema) {}
export class SnapshotDto extends createZodDto(SnapshotSchema) {}
export class ListSnapshotsResponseDto extends createZodDto(ListSnapshotsResponseSchema) {}
export class GetSnapshotResponseDto extends createZodDto(GetSnapshotResponseSchema) {}
export class RepositorySnapshotRestoreRequestDto extends createZodDto(RepositorySnapshotRestoreRequestSchema) {}
export class RepositorySnapshotRestoreFromPointRequestDto extends createZodDto(
  RepositorySnapshotRestoreFromPointRequestSchema,
) {}
export class JobResponseDto extends createZodDto(JobResponseSchema) {}
export class InspectedLocalRepositoryDto extends createZodDto(InspectedLocalRepositorySchema) {}
export class RepositoryInspectResponseDto extends createZodDto(RepositoryInspectResponseSchema) {}
