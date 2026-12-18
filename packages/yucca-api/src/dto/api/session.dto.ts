import { ConnectionTypes, isoDatetimeToDate } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const SessionKindSchema = z.enum(['web', 'device']).meta({ id: 'SessionKind' });

const SessionSchema = z
  .object({
    id: z.string(),
    kind: SessionKindSchema.nullable().describe('Null for sessions created before kinds were recorded'),
    current: z.boolean().describe('Whether this is the session making the request'),
    createdAt: isoDatetimeToDate.nullable().describe('Null for sessions created before this was recorded'),
    lastSeenAt: isoDatetimeToDate.nullable(),
    lastSeenIp: z.string().nullable(),
    userAgent: z.string().nullable(),
    connection: z
      .object({
        id: z.string(),
        name: z.string(),
        type: z.string().meta({ enum: ConnectionTypes }),
      })
      .nullable()
      .describe('The connection a device session is bound to'),
  })
  .meta({ id: 'UserSessionDto' });

const SessionListResponseSchema = z
  .object({ sessions: z.array(SessionSchema) })
  .meta({ id: 'UserSessionListResponseDto' });

const SessionRevokeOthersResponseSchema = z
  .object({ revoked: z.number().describe('Number of web sessions signed out') })
  .meta({ id: 'UserSessionRevokeOthersResponseDto' });

export class UserSessionDto extends createZodDto(SessionSchema, { codec: true }) {}
export class UserSessionListResponseDto extends createZodDto(SessionListResponseSchema, { codec: true }) {}
export class UserSessionRevokeOthersResponseDto extends createZodDto(SessionRevokeOthersResponseSchema) {}
