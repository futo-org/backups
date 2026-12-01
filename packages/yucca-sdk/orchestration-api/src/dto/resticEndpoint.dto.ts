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
    appendOnly: z.boolean().optional().default(false),
  })
  .meta({ id: 'ResticEndpointCreateRequestDto' });

const ResticEndpointSecretResponseSchema = z
  .object({
    endpoint: ResticEndpointSchema,
    secret: z.string().describe('Shown once; only its hash is kept'),
  })
  .meta({ id: 'ResticEndpointSecretResponseDto' });

export class ResticEndpointDto extends createZodDto(ResticEndpointSchema) {}
export class ResticEndpointListResponseDto extends createZodDto(ResticEndpointListResponseSchema) {}
export class ResticEndpointCreateRequestDto extends createZodDto(ResticEndpointCreateRequestSchema) {}
export class ResticEndpointSecretResponseDto extends createZodDto(ResticEndpointSecretResponseSchema) {}
