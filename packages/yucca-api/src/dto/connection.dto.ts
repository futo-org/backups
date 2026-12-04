import { ConnectionTypes, isoDatetimeToDate, singleLineText } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { ConnectionAdoptSkipReason } from 'src/enum.js';
import { z } from 'zod';

const ConnectionNameSchema = singleLineText.min(1).max(120);

const ConnectionSchema = z
  .object({
    id: z.string(),
    type: z.string().meta({ enum: ConnectionTypes }),
    name: z.string(),
    createdAt: isoDatetimeToDate,
    lastSeenAt: isoDatetimeToDate.nullable(),
    repositoryCount: z.number(),
    sessionCount: z
      .number()
      .describe(
        'Devices signed in to this connection; deleting it while any are requires `force`, which signs them out.',
      ),
    inUse: z
      .boolean()
      .describe(
        'A device signed in to this connection was seen recently; force-deleting it also requires `confirmInUse`.',
      ),
    sizeBytes: z.number().describe('Rolled-up storage across this connection’s repositories (RGW size).'),
    objectCount: z.number().describe('Rolled-up object count across this connection’s repositories.'),
    billableBytes: z.number().describe('Billed bytes: per-object min-size floor applied (immich exempt).'),
  })
  .meta({ id: 'ConnectionDto' });

const ConnectionListResponseSchema = z
  .object({ connections: z.array(ConnectionSchema) })
  .meta({ id: 'ConnectionListResponseDto' });

const ConnectionCreateRequestSchema = z
  .object({
    type: z.enum(ConnectionTypes),
    name: ConnectionNameSchema,
  })
  .meta({ id: 'ConnectionCreateRequestDto' });

const ConnectionUpdateRequestSchema = z
  .object({ name: ConnectionNameSchema })
  .meta({ id: 'ConnectionUpdateRequestDto' });

const ConnectionResponseSchema = z.object({ connection: ConnectionSchema }).meta({ id: 'ConnectionResponseDto' });

const ConnectionAdoptRequestSchema = z
  .object({
    repositoryIds: z
      .array(z.uuid())
      .nonempty()
      .describe('Repositories to move to this one, from the default connection or a connection of the same type'),
  })
  .meta({ id: 'ConnectionAdoptRequestDto' });

const ConnectionAdoptResponseSchema = z
  .object({
    adopted: z.array(z.string()).describe('Repositories now on this connection, including those already on it'),
    skipped: z
      .array(
        z.object({
          id: z.string(),
          reason: z.enum(ConnectionAdoptSkipReason).meta({ id: 'ConnectionAdoptSkipReason' }),
        }),
      )
      .describe('Repositories left where they were'),
  })
  .meta({ id: 'ConnectionAdoptResponseDto' });

const ConnectionDeleteQuerySchema = z
  .object({
    force: z
      .stringbool()
      .optional()
      .meta({ type: 'boolean' })
      .describe('Sign out every device bound to this connection instead of refusing with 409'),
    confirmInUse: z
      .stringbool()
      .optional()
      .meta({ type: 'boolean' })
      .describe('With `force`, also sign out a device that was seen recently instead of refusing with 409'),
  })
  .meta({ id: 'ConnectionDeleteQueryDto' });

export class ConnectionDto extends createZodDto(ConnectionSchema) {}
export class ConnectionListResponseDto extends createZodDto(ConnectionListResponseSchema, { codec: true }) {}
export class ConnectionCreateRequestDto extends createZodDto(ConnectionCreateRequestSchema) {}
export class ConnectionUpdateRequestDto extends createZodDto(ConnectionUpdateRequestSchema) {}
export class ConnectionResponseDto extends createZodDto(ConnectionResponseSchema) {}
export class ConnectionAdoptRequestDto extends createZodDto(ConnectionAdoptRequestSchema) {}
export class ConnectionAdoptResponseDto extends createZodDto(ConnectionAdoptResponseSchema) {}
export class ConnectionDeleteQueryDto extends createZodDto(ConnectionDeleteQuerySchema) {}
