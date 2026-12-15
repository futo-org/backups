import { createZodDto } from 'nestjs-zod';
import { TicketAction } from 'src/schema/enum.js';
import { z } from 'zod';
import { RepositoryMeterSchema, RepositoryMetricsSchema } from './repository.dto.js';

const TicketActionSchema = z.enum(TicketAction).meta({ id: 'TicketAction' });

const TicketCreateRequestSchema = z
  .object({
    action: TicketActionSchema,
    repositoryId: z.uuid().optional().describe('Repository the ticket is bound to, for repository actions'),
    connectionId: z.uuid().optional().describe('Connection the ticket is bound to, for connection actions'),
  })
  .refine(
    ({ action, repositoryId, connectionId }) =>
      action === TicketAction.DeleteConnection
        ? connectionId !== undefined && repositoryId === undefined
        : repositoryId !== undefined && connectionId === undefined,
    { message: 'connection.delete takes connectionId; every other action takes repositoryId' },
  )
  .meta({ id: 'TicketCreateRequestDto' });

const TicketCreateResponseSchema = z
  .object({ redirectTo: z.string().describe('IdP URL the browser must be sent to') })
  .meta({ id: 'TicketCreateResponseDto' });

const TicketConnectionSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    repositoryCount: z.number(),
    sizeBytes: z.number().describe('Rolled-up storage across the connection’s repositories (RGW size).'),
  })
  .meta({ id: 'TicketConnectionDto' });

const TicketSchema = z
  .object({
    id: z.string(),
    action: TicketActionSchema,
    repositoryId: z.string().nullable(),
    repositoryName: z.string().nullable(),
    metrics: RepositoryMetricsSchema.nullable(),
    meter: RepositoryMeterSchema.optional(),
    connection: TicketConnectionSchema.nullable().describe('Set for connection actions'),
  })
  .meta({ id: 'TicketDto' });

export class TicketCreateRequestDto extends createZodDto(TicketCreateRequestSchema) {}
export class TicketCreateResponseDto extends createZodDto(TicketCreateResponseSchema) {}
export class TicketDto extends createZodDto(TicketSchema) {}
