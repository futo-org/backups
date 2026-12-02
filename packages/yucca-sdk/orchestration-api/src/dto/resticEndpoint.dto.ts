import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const RESTIC_ENDPOINT_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;

const ResticEndpointSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    appendOnly: z.boolean(),
    repositoryId: z.string(),
    createdAt: z.string(),
    sizeBytes: z.int().optional(),
  })
  .meta({ id: 'ResticEndpointDto' });

const ResticEndpointListResponseSchema = z
  .object({
    enabled: z.boolean(),
    port: z.int().optional(),
    publicUrl: z.string().optional(),
    endpoints: z.array(ResticEndpointSchema),
  })
  .meta({ id: 'ResticEndpointListResponseDto' });

const ResticEndpointCreateRequestSchema = z
  .object({
    name: z
      .string()
      .regex(
        RESTIC_ENDPOINT_NAME_PATTERN,
        'Use 1-63 lowercase letters, digits, dashes or underscores, starting with a letter or digit',
      ),
    appendOnly: z
      .boolean()
      .optional()
      .default(false)
      .describe('Ignored with repositoryId: the endpoint inherits the append-only setting of that repository'),
    repositoryId: z
      .string()
      .optional()
      .describe(
        'An existing repository to serve instead of creating one, from futoBackupsGetResticEndpointRepositories',
      ),
  })
  .meta({ id: 'ResticEndpointCreateRequestDto' });

const ResticEndpointRepositorySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    appendOnly: z.boolean(),
    sizeBytes: z.int(),
    connectionName: z.string().optional(),
    connectionType: z.string(),
    thisInstance: z.boolean().describe('The repository belongs to the connection of this instance'),
  })
  .meta({ id: 'ResticEndpointRepositoryDto' });

const ResticEndpointRepositoryListResponseSchema = z
  .object({
    repositories: z.array(ResticEndpointRepositorySchema),
  })
  .meta({ id: 'ResticEndpointRepositoryListResponseDto' });

const ResticEndpointSecretResponseSchema = z
  .object({
    endpoint: ResticEndpointSchema,
    secret: z.string().describe('Shown once; only its hash is kept'),
  })
  .meta({ id: 'ResticEndpointSecretResponseDto' });

export class ResticEndpointDto extends createZodDto(ResticEndpointSchema) {}
export class ResticEndpointListResponseDto extends createZodDto(ResticEndpointListResponseSchema) {}
export class ResticEndpointCreateRequestDto extends createZodDto(ResticEndpointCreateRequestSchema) {}
export class ResticEndpointRepositoryDto extends createZodDto(ResticEndpointRepositorySchema) {}
export class ResticEndpointRepositoryListResponseDto extends createZodDto(ResticEndpointRepositoryListResponseSchema) {}
export class ResticEndpointSecretResponseDto extends createZodDto(ResticEndpointSecretResponseSchema) {}
