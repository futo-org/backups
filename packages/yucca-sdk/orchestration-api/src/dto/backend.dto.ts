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
    error: z.string().optional(),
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

const CreateLocalBackendRequestSchema = z.object({ path: z.string() }).meta({ id: 'CreateLocalBackendRequestDto' });

export class BackendDto extends createZodDto(BackendSchema) {}
export class BackendsResponseDto extends createZodDto(BackendsResponseSchema) {}
export class BackendResponseDto extends createZodDto(BackendResponseSchema) {}
export class BackendUsageResponseDto extends createZodDto(BackendUsageResponseSchema) {}
export class CreateLocalBackendRequestDto extends createZodDto(CreateLocalBackendRequestSchema) {}
