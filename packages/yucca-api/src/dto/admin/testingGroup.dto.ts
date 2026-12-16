import { isoDatetimeToDate, singleLineText, TESTING_GROUP_STAGES } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const TestingGroupSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    stage: z.enum(TESTING_GROUP_STAGES).nullable().describe('Grants every flag at this stage or a riper one'),
    flags: z.array(z.string()).describe('Flags granted on top of the stage'),
    grantedFlags: z.array(z.string()).describe('Registered flags the group turns on right now'),
    discordTesterRole: z.boolean().describe('Members with a linked Discord account get the tester role'),
    memberCount: z.number(),
    createdAt: isoDatetimeToDate,
    updatedAt: isoDatetimeToDate,
  })
  .meta({ id: 'TestingGroupDto' });

const TestingGroupMemberSchema = z
  .object({
    userId: z.string(),
    email: z.string(),
    name: z.string(),
    addedBy: z.string().describe('Admin sub, or invite-link when the user joined through a link'),
    inviteLinkId: z.string().nullable(),
    inviteLinkLabel: z.string().nullable(),
    createdAt: isoDatetimeToDate,
  })
  .meta({ id: 'TestingGroupMemberDto' });

const TestingGroupInviteLinkSchema = z
  .object({
    id: z.string(),
    label: z.string().nullable(),
    inviteUrl: z.string(),
    maxUses: z.number().nullable(),
    uses: z.number(),
    expiresAt: isoDatetimeToDate.nullable(),
    revokedAt: isoDatetimeToDate.nullable(),
    createdBy: z.string(),
    createdAt: isoDatetimeToDate,
  })
  .meta({ id: 'TestingGroupInviteLinkDto' });

const TestingGroupListResponseSchema = z
  .object({ items: z.array(TestingGroupSchema) })
  .meta({ id: 'TestingGroupListResponseDto' });

const TestingGroupResponseSchema = z.object({ group: TestingGroupSchema }).meta({ id: 'TestingGroupResponseDto' });

const TestingGroupGetResponseSchema = z
  .object({
    group: TestingGroupSchema,
    members: z.array(TestingGroupMemberSchema),
    inviteLinks: z.array(TestingGroupInviteLinkSchema),
  })
  .meta({ id: 'TestingGroupGetResponseDto' });

const scopeFields = {
  stage: z.enum(TESTING_GROUP_STAGES).nullable().optional(),
  flags: z.array(z.string()).max(100).optional(),
  discordTesterRole: z.boolean().optional(),
};

const TestingGroupCreateRequestSchema = z
  .object({
    name: singleLineText.min(1).max(100),
    description: singleLineText.max(500).nullable().optional(),
    ...scopeFields,
  })
  .meta({ id: 'TestingGroupCreateRequestDto' });

const TestingGroupUpdateRequestSchema = z
  .object({
    name: singleLineText.min(1).max(100).optional(),
    description: singleLineText.max(500).nullable().optional(),
    ...scopeFields,
  })
  .meta({ id: 'TestingGroupUpdateRequestDto' });

const TestingGroupMembersAddRequestSchema = z
  .object({
    userIds: z.array(z.uuid()).min(1).max(500),
    notify: z.boolean().describe('Email each newly added member'),
  })
  .meta({ id: 'TestingGroupMembersAddRequestDto' });

const TestingGroupMembersAddResponseSchema = z
  .object({
    added: z.array(z.string()).describe('User ids that were not members yet'),
    notified: z.number().describe('Newly added members the email reached'),
  })
  .meta({ id: 'TestingGroupMembersAddResponseDto' });

const TestingGroupInviteLinkCreateRequestSchema = z
  .object({
    label: singleLineText.max(100).optional().describe('Internal note, e.g. where the link was shared'),
    maxUses: z.int().min(1).max(2_147_483_647).optional().describe('Unlimited when omitted'),
    expiresAt: isoDatetimeToDate.optional().describe('Never expires when omitted'),
  })
  .meta({ id: 'TestingGroupInviteLinkCreateRequestDto' });

const TestingGroupInviteLinkResponseSchema = z
  .object({ inviteLink: TestingGroupInviteLinkSchema })
  .meta({ id: 'TestingGroupInviteLinkResponseDto' });

export class TestingGroupDto extends createZodDto(TestingGroupSchema) {}
export class TestingGroupMemberDto extends createZodDto(TestingGroupMemberSchema) {}
export class TestingGroupInviteLinkDto extends createZodDto(TestingGroupInviteLinkSchema) {}
export class TestingGroupListResponseDto extends createZodDto(TestingGroupListResponseSchema) {}
export class TestingGroupResponseDto extends createZodDto(TestingGroupResponseSchema) {}
export class TestingGroupGetResponseDto extends createZodDto(TestingGroupGetResponseSchema) {}
export class TestingGroupCreateRequestDto extends createZodDto(TestingGroupCreateRequestSchema) {}
export class TestingGroupUpdateRequestDto extends createZodDto(TestingGroupUpdateRequestSchema) {}
export class TestingGroupMembersAddRequestDto extends createZodDto(TestingGroupMembersAddRequestSchema) {}
export class TestingGroupMembersAddResponseDto extends createZodDto(TestingGroupMembersAddResponseSchema) {}
export class TestingGroupInviteLinkCreateRequestDto extends createZodDto(TestingGroupInviteLinkCreateRequestSchema) {}
export class TestingGroupInviteLinkResponseDto extends createZodDto(TestingGroupInviteLinkResponseSchema) {}
