import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { BackendType } from '../enum.js';

export const BackendTypeSchema = z.enum(BackendType).meta({ id: 'BackendType' });

export const BackendSchema = z
  .object({
    id: z.string(),
    type: BackendTypeSchema,
    description: z.string(),
    isOnline: z.boolean(),
    signedOut: z
      .boolean()
      .optional()
      .describe('Whether FUTO Backups rejected the stored session, so the account must log in again'),
    error: z.string().optional(),
    email: z.string().optional().describe('Email of the FUTO Backups account this server is linked to'),
    webUrl: z
      .string()
      .optional()
      .describe('FUTO Backups web app where the linked account is managed, for backups not held by this server'),
  })
  .meta({ id: 'BackendDto' });

const BackendsResponseSchema = z.object({ backends: z.array(BackendSchema) }).meta({ id: 'BackendsResponseDto' });

const BackendResponseSchema = z.object({ backend: BackendSchema }).meta({ id: 'BackendResponseDto' });

const BackendUsageResponseSchema = z
  .object({
    billableBytes: z
      .int()
      .describe('Billed bytes across every connection of the connected FUTO Backups account, 0 when none is connected'),
  })
  .meta({ id: 'BackendUsageResponseDto' });

const BackendFeaturesResponseSchema = z
  .object({
    features: z
      .record(z.string(), z.boolean())
      .describe('Feature flags of the connected FUTO Backups account, empty when none is connected'),
  })
  .meta({ id: 'BackendFeaturesResponseDto' });

const CreateLocalBackendRequestSchema = z.object({ path: z.string() }).meta({ id: 'CreateLocalBackendRequestDto' });

const CreateS3BackendRequestSchema = z
  .object({
    endpoint: z.string().trim().min(1).describe('Base URL of the S3-compatible service, e.g. https://s3.amazonaws.com'),
    region: z.string().trim().default('').describe('Signing region; us-east-1 when empty'),
    bucket: z.string().trim().min(1),
    prefix: z.string().trim().default('').describe('Folder in the bucket that holds the repositories'),
    accessKeyId: z.string().trim().min(1),
    secretAccessKey: z.string().min(1),
    insecureTls: z
      .boolean()
      .default(false)
      .describe('Accept any certificate from an https endpoint, for storage with a self-signed certificate'),
  })
  .meta({ id: 'CreateS3BackendRequestDto' });

const BackendReferenceSchema = z.object({ id: z.string(), name: z.string() }).meta({ id: 'BackendReferenceDto' });

const BackendReferencesResponseSchema = z
  .object({
    repositories: z.array(BackendReferenceSchema).describe('Repositories this server stores on the backend'),
    schedules: z
      .array(BackendReferenceSchema)
      .describe(
        'Backup schedules that include one of those repositories, except the one the Immich integration manages',
      ),
    immichIntegration: z.boolean().describe('Whether the Immich integration backs up to this backend'),
    canDeleteData: z.boolean().describe('Whether this server can delete the repository data stored on the backend'),
  })
  .meta({ id: 'BackendReferencesResponseDto' });

const BackendDeleteRequestSchema = z
  .object({
    deleteData: z
      .boolean()
      .default(false)
      .describe('Also delete the repository data on the backend; by default only this server forgets it'),
    detachSchedules: z
      .boolean()
      .default(false)
      .describe('Remove the backend repositories from the backup schedules that include them'),
    detachImmichIntegration: z
      .boolean()
      .default(false)
      .describe('Turn off the Immich integration and remove its schedule when it backs up to this backend'),
  })
  .meta({ id: 'BackendDeleteRequestDto' });

export class BackendDto extends createZodDto(BackendSchema) {}
export class BackendsResponseDto extends createZodDto(BackendsResponseSchema) {}
export class BackendResponseDto extends createZodDto(BackendResponseSchema) {}
export class BackendUsageResponseDto extends createZodDto(BackendUsageResponseSchema) {}
export class BackendFeaturesResponseDto extends createZodDto(BackendFeaturesResponseSchema) {}
export class CreateLocalBackendRequestDto extends createZodDto(CreateLocalBackendRequestSchema) {}
export class CreateS3BackendRequestDto extends createZodDto(CreateS3BackendRequestSchema) {}
export class BackendReferencesResponseDto extends createZodDto(BackendReferencesResponseSchema) {}
export class BackendDeleteRequestDto extends createZodDto(BackendDeleteRequestSchema) {}
