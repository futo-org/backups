import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const TestingGroupInvitePreviewSchema = z
  .object({
    name: z.string(),
    description: z.string().nullable(),
  })
  .meta({ id: 'TestingGroupInvitePreviewDto' });

const TestingGroupJoinRequestSchema = z
  .object({ token: z.string().min(1).max(128) })
  .meta({ id: 'TestingGroupJoinRequestDto' });

const TestingGroupJoinResponseSchema = z
  .object({ alreadyMember: z.boolean().describe('The link was not used up because the user was already in the group') })
  .meta({ id: 'TestingGroupJoinResponseDto' });

export class TestingGroupInvitePreviewDto extends createZodDto(TestingGroupInvitePreviewSchema) {}
export class TestingGroupJoinRequestDto extends createZodDto(TestingGroupJoinRequestSchema) {}
export class TestingGroupJoinResponseDto extends createZodDto(TestingGroupJoinResponseSchema) {}
