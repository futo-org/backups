import { isoDatetimeToDate, singleLineText } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { ApiTokenScope } from 'src/enum.js';
import { z } from 'zod';

export const ApiTokenScopeSchema = z.enum(ApiTokenScope).meta({ id: 'ApiTokenScope' });

const ApiTokenSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    prefix: z.string().describe('The first characters of the token, to tell tokens apart'),
    scopes: z.array(ApiTokenScopeSchema).describe('A write scope also grants the matching read scope'),
    createdAt: isoDatetimeToDate,
    expiresAt: isoDatetimeToDate.nullable().describe('Null when the token never expires'),
    lastUsedAt: isoDatetimeToDate.nullable(),
    lastUsedIp: z.string().nullable(),
  })
  .meta({ id: 'ApiTokenDto' });

const ApiTokenListResponseSchema = z
  .object({ tokens: z.array(ApiTokenSchema) })
  .meta({ id: 'ApiTokenListResponseDto' });

const ApiTokenNameSchema = singleLineText.min(1).max(100);
const ApiTokenExpiresAtSchema = isoDatetimeToDate.nullable().describe('Null for a token that never expires');

const ApiTokenCreateRequestSchema = z
  .object({
    name: ApiTokenNameSchema,
    scopes: z.array(ApiTokenScopeSchema).min(1),
    expiresAt: ApiTokenExpiresAtSchema,
  })
  .meta({ id: 'ApiTokenCreateRequestDto' });

const ApiTokenUpdateRequestSchema = z.object({ name: ApiTokenNameSchema }).meta({ id: 'ApiTokenUpdateRequestDto' });

const ApiTokenRotateRequestSchema = z
  .object({ expiresAt: ApiTokenExpiresAtSchema })
  .meta({ id: 'ApiTokenRotateRequestDto' });

const ApiTokenCreateResponseSchema = z
  .object({
    token: ApiTokenSchema,
    secret: z.string().describe('Shown once; send it as "Authorization: Bearer <secret>"'),
  })
  .meta({ id: 'ApiTokenCreateResponseDto' });

export class ApiTokenDto extends createZodDto(ApiTokenSchema, { codec: true }) {}
export class ApiTokenListResponseDto extends createZodDto(ApiTokenListResponseSchema, { codec: true }) {}
export class ApiTokenCreateRequestDto extends createZodDto(ApiTokenCreateRequestSchema) {}
export class ApiTokenUpdateRequestDto extends createZodDto(ApiTokenUpdateRequestSchema) {}
export class ApiTokenRotateRequestDto extends createZodDto(ApiTokenRotateRequestSchema) {}
export class ApiTokenCreateResponseDto extends createZodDto(ApiTokenCreateResponseSchema, { codec: true }) {}
