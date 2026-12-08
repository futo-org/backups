import { singleLineText } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { DeviceFlowEventType, DeviceFlowFailureReason, DeviceFlowPollStatus } from 'src/enum.js';
import { z } from 'zod';

export const DeviceConnectionNameSchema = singleLineText.max(255);

const AuthSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    sessionId: z.string(),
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
  connectionType: z.string().optional().describe('immich | standalone | restic | macos | windows'),
  connectionName: DeviceConnectionNameSchema.optional().describe('Instance name, e.g. a hostname'),
  connectionId: z
    .uuid()
    .optional()
    .describe(
      'Connection this client was signed in to before; reused, and renamed to `connectionName`, when it belongs to the same user and type',
    ),
  repositoryIds: z
    .array(z.uuid())
    .max(1000)
    .optional()
    .describe(
      'Repositories this client backs up to; a same-type connection holding them is kept, and empty duplicates are merged into it',
    ),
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
