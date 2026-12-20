import { ConnectionTypes, singleLineText } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { ApiTokenScopeSchema } from 'src/dto/api/apiToken.dto.js';
import { DeviceFlowEventType, DeviceFlowFailureReason, DeviceFlowPollStatus } from 'src/enum.js';
import { z } from 'zod';

export const DeviceConnectionNameSchema = singleLineText.max(255);

const AuthSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    sessionId: z.string().nullable().describe('Null when authenticated with an API token'),
    apiTokenId: z.string().nullable().describe('Null when authenticated with a session'),
    scopes: z
      .array(ApiTokenScopeSchema)
      .nullable()
      .describe('What the API token may do; null for a session, which may do anything'),
    connectionId: z.string().nullable(),
    features: z.record(z.string(), z.boolean()),
  })
  .meta({ id: 'AuthDto' });

const DeviceFlowFailureReasonSchema = z.enum(DeviceFlowFailureReason).meta({ id: 'DeviceFlowFailureReason' });

const DeviceFlowEventSchema = z
  .object({
    type: z.enum(DeviceFlowEventType).meta({ id: 'DeviceFlowEventType', deprecated: true }),
    userCode: z.string().optional(),
    verificationUri: z.string().optional(),
    accessToken: z.string().optional(),
    userId: z.string().optional(),
    reason: DeviceFlowFailureReasonSchema.optional(),
  })
  .meta({ id: 'DeviceFlowEventDto', deprecated: true });

const DeviceFlowStartSchema = z
  .object({
    deviceCode: z.string().describe('Device verification code'),
    userCode: z.string().describe('End-user verification code'),
    verificationUri: z.string().describe('End-user verification URI'),
    verificationUriComplete: z.string().optional().describe('Verification URI including the user code'),
    expiresIn: z.number().int().describe('Seconds until the device code expires'),
    interval: z.number().int().optional().describe('Minimum seconds between polls'),
  })
  .meta({ id: 'DeviceFlowStartDto' });

const DeviceFlowIdentityPollRequestSchema = z
  .object({
    deviceCode: z.string().min(1).describe('Device verification code'),
  })
  .meta({ id: 'DeviceFlowIdentityPollRequestDto' });

const DeviceFlowPollRequestSchema = DeviceFlowIdentityPollRequestSchema.extend({
  connectionType: z.string().optional().describe(ConnectionTypes.join(' | ')),
  connectionName: DeviceConnectionNameSchema.optional().describe('Instance name, e.g. a hostname'),
}).meta({ id: 'DeviceFlowPollRequestDto' });

const DeviceFlowPollSchema = z
  .object({
    status: z.enum(DeviceFlowPollStatus).meta({ id: 'DeviceFlowPollStatus', description: 'Poll status' }),
    accessToken: z.string().optional().describe('Device session token'),
    userId: z.string().optional().describe('Authenticated user ID'),
    reason: DeviceFlowFailureReasonSchema.optional().describe('Failure reason'),
  })
  .meta({ id: 'DeviceFlowPollDto' });

export class AuthDto extends createZodDto(AuthSchema) {}
export class DeviceFlowEventDto extends createZodDto(DeviceFlowEventSchema) {}
export class DeviceFlowStartDto extends createZodDto(DeviceFlowStartSchema) {}
export class DeviceFlowIdentityPollRequestDto extends createZodDto(DeviceFlowIdentityPollRequestSchema) {}
export class DeviceFlowPollRequestDto extends createZodDto(DeviceFlowPollRequestSchema) {}
export class DeviceFlowPollDto extends createZodDto(DeviceFlowPollSchema) {}
