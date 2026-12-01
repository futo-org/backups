import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const ApiKeySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    prefix: z.string().describe('The first characters of the key, to tell keys apart'),
    createdAt: z.string(),
    lastUsedAt: z.string().optional(),
  })
  .meta({ id: 'ApiKeyDto' });

const ApiKeyListResponseSchema = z.object({ keys: z.array(ApiKeySchema) }).meta({ id: 'ApiKeyListResponseDto' });

const ApiKeyCreateRequestSchema = z
  .object({ name: z.string().trim().min(1).max(100) })
  .meta({ id: 'ApiKeyCreateRequestDto' });

const ApiKeyCreateResponseSchema = z
  .object({
    key: ApiKeySchema,
    secret: z.string().describe('Shown once; send it as "Authorization: Bearer <secret>"'),
  })
  .meta({ id: 'ApiKeyCreateResponseDto' });

export class ApiKeyDto extends createZodDto(ApiKeySchema) {}
export class ApiKeyListResponseDto extends createZodDto(ApiKeyListResponseSchema) {}
export class ApiKeyCreateRequestDto extends createZodDto(ApiKeyCreateRequestSchema) {}
export class ApiKeyCreateResponseDto extends createZodDto(ApiKeyCreateResponseSchema) {}
