import { ConnectionTypes, isoDatetimeToDate } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const ConnectionAdminSchema = z
  .object({
    id: z.string(),
    userId: z.string(),
    type: z.string().describe(ConnectionTypes.join(' | ')),
    name: z.string().describe('User-facing label; the user can rename it.'),
    clientName: z
      .string()
      .describe('Instance identifier the client sent at device login (e.g. a hostname); never changes.'),
    createdAt: isoDatetimeToDate,
    lastSeenAt: isoDatetimeToDate.nullable(),
  })
  .meta({ id: 'ConnectionAdminDto' });

const ConnectionListResponseSchema = z
  .object({ connections: z.array(ConnectionAdminSchema) })
  .meta({ id: 'ConnectionListResponseDto' });

export class ConnectionAdminDto extends createZodDto(ConnectionAdminSchema) {}
export class ConnectionListResponseDto extends createZodDto(ConnectionListResponseSchema) {}
