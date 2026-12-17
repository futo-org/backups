import { renderTestingGroupAddedEmail } from '@common/emails';
import { featureFlagByKey, featureFlagDefs, testingGroupGrants, TestingGroupStage } from '@common/server';
import { EmailMessage, EmailRepository } from '@common/server/email';
import { LoggerRepository, WideContextRepository } from '@common/server/otel';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Selectable } from 'kysely';
import {
  TestingGroupCreateRequestDto,
  TestingGroupDto,
  TestingGroupGetResponseDto,
  TestingGroupInviteLinkCreateRequestDto,
  TestingGroupInviteLinkDto,
  TestingGroupInviteLinkResponseDto,
  TestingGroupListResponseDto,
  TestingGroupMembersAddRequestDto,
  TestingGroupMembersAddResponseDto,
  TestingGroupResponseDto,
  TestingGroupUpdateRequestDto,
} from 'src/dto/admin/testingGroup.dto.js';
import { AuthDto } from 'src/dto/auth.dto.js';
import { env } from 'src/env.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { TestingGroupRepository } from 'src/repositories/testingGroup.repository.js';
import { TestingGroupTable } from 'src/schema/tables/testingGroup.table.js';
import { TestingGroupInviteLinkTable } from 'src/schema/tables/testingGroupInviteLink.table.js';
import { isUniqueViolation } from 'src/utils/database.js';
import { generateInviteToken } from 'src/utils/invite-token.js';

type TestingGroupRow = Selectable<TestingGroupTable> & { memberCount?: string | number | null };

@Injectable()
export class TestingGroupService {
  constructor(
    private readonly testingGroups: TestingGroupRepository,
    private readonly suppressions: EmailSuppressionRepository,
    private readonly email: EmailRepository,
    private readonly logger: LoggerRepository,
    private readonly wideContext: WideContextRepository,
  ) {}

  async list(): Promise<TestingGroupListResponseDto> {
    const groups = await this.testingGroups.list();
    return { items: groups.map((group) => toGroupDto(group)) };
  }

  async get(id: string): Promise<TestingGroupGetResponseDto> {
    const group = await this.getOrThrow(id);
    const [members, inviteLinks] = await Promise.all([
      this.testingGroups.listMembers(id),
      this.testingGroups.listLinks(id),
    ]);
    return {
      group: toGroupDto({ ...group, memberCount: members.length }),
      members,
      inviteLinks: inviteLinks.map((link) => toInviteLinkDto(link)),
    };
  }

  async create(auth: AuthDto, dto: TestingGroupCreateRequestDto): Promise<TestingGroupResponseDto> {
    const name = dto.name.trim();
    const scope = validScope(dto.stage ?? null, dto.flags ?? []);

    const group = await withUniqueName(() =>
      this.testingGroups.create({
        name,
        description: dto.description?.trim() || null,
        discordTesterRole: dto.discordTesterRole ?? false,
        ...scope,
      }),
    );
    this.logger.info(`Testing group '${group.name}' created by ${auth.sub}`);
    return { group: toGroupDto({ ...group, memberCount: 0 }) };
  }

  async update(auth: AuthDto, id: string, dto: TestingGroupUpdateRequestDto): Promise<TestingGroupResponseDto> {
    const current = await this.getOrThrow(id);
    const name = dto.name?.trim() ?? current.name;
    const scope = validScope(
      dto.stage === undefined ? current.stage : dto.stage,
      dto.flags === undefined ? current.flags : dto.flags,
    );

    const group = await withUniqueName(() =>
      this.testingGroups.update(id, {
        name,
        description: dto.description === undefined ? current.description : dto.description?.trim() || null,
        discordTesterRole: dto.discordTesterRole ?? current.discordTesterRole,
        ...scope,
      }),
    );
    if (!group) {
      throw new NotFoundException(`No testing group with id ${id}`);
    }
    this.wideContext.assignContext({
      testingGroup: { id, ...scope, discordTesterRole: group.discordTesterRole, updatedBy: auth.sub },
    });
    this.logger.info(`Testing group '${group.name}' updated by ${auth.sub}`);
    return { group: toGroupDto({ ...group, memberCount: await this.testingGroups.countMembers(id) }) };
  }

  async delete(auth: AuthDto, id: string): Promise<void> {
    if (!(await this.testingGroups.delete(id))) {
      throw new NotFoundException(`No testing group with id ${id}`);
    }
    this.logger.info(`Testing group ${id} deleted by ${auth.sub}`);
  }

  async addMembers(
    auth: AuthDto,
    id: string,
    dto: TestingGroupMembersAddRequestDto,
  ): Promise<TestingGroupMembersAddResponseDto> {
    const group = await this.getOrThrow(id);
    const userIds = [...new Set(dto.userIds)];
    const users = await this.testingGroups.getUsers(userIds);
    const missing = userIds.filter((userId) => !users.some((user) => user.id === userId));
    if (missing.length > 0) {
      throw new BadRequestException(`Unknown users: ${missing.join(', ')}`);
    }

    const added = await this.testingGroups.addMembers(id, userIds, auth.sub);
    this.logger.info(`${added.length} users added to testing group '${group.name}' by ${auth.sub}`);

    const notified = dto.notify
      ? await this.notify(
          group.name,
          users.filter((user) => added.includes(user.id) && !user.disabled).map((user) => user.email),
        )
      : 0;
    return { added, notified };
  }

  async removeMember(auth: AuthDto, id: string, userId: string): Promise<void> {
    await this.getOrThrow(id);
    if (!(await this.testingGroups.removeMember(id, userId))) {
      throw new NotFoundException(`User ${userId} is not in this testing group`);
    }
    this.logger.info(`User ${userId} removed from testing group ${id} by ${auth.sub}`);
  }

  async createInviteLink(
    auth: AuthDto,
    id: string,
    dto: TestingGroupInviteLinkCreateRequestDto,
  ): Promise<TestingGroupInviteLinkResponseDto> {
    await this.getOrThrow(id);
    const link = await this.testingGroups.createLink({
      testingGroupId: id,
      label: dto.label?.trim() || null,
      token: generateInviteToken(),
      maxUses: dto.maxUses ?? null,
      expiresAt: dto.expiresAt ?? null,
      createdBy: auth.sub,
    });
    return { inviteLink: toInviteLinkDto(link) };
  }

  async revokeInviteLink(id: string, linkId: string): Promise<TestingGroupInviteLinkResponseDto> {
    const link = await this.testingGroups.getLink(id, linkId);
    if (!link) {
      throw new NotFoundException(`No invite link with id ${linkId} in this testing group`);
    }
    await this.testingGroups.revokeLink(linkId);
    return { inviteLink: toInviteLinkDto((await this.testingGroups.getLink(id, linkId))!) };
  }

  private async notify(groupName: string, emails: string[]): Promise<number> {
    if (emails.length === 0 || !this.email.isEnabled()) {
      return 0;
    }
    const suppressed = await this.suppressions.suppressedAmong(
      emails.map((email) => email.toLowerCase()),
      ['bounced', 'complained'],
    );
    const recipients = emails.filter((email) => !suppressed.has(email.toLowerCase()));
    if (recipients.length === 0) {
      return 0;
    }

    const rendered = await renderTestingGroupAddedEmail({
      groupName,
      dashboardUrl: new URL('/dashboard', env.WEB_BASE_URL).href,
    });
    const messages: EmailMessage[] = recipients.map((to) => ({ to, tag: 'testing-group-added', ...rendered }));
    const results = await this.email.sendBatch(messages).catch((error: unknown) => {
      this.logger.error(error, 'Failed to send testing group emails');
      return [];
    });
    return results.filter((result) => result.errorCode === 0).length;
  }

  private async getOrThrow(id: string) {
    const group = await this.testingGroups.get(id);
    if (!group) {
      throw new NotFoundException(`No testing group with id ${id}`);
    }
    return group;
  }
}

const withUniqueName = async <T>(write: () => Promise<T>): Promise<T> => {
  try {
    return await write();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictException('A testing group with this name already exists');
    }
    throw error;
  }
};

const validScope = (stage: string | null, flags: string[]) => {
  const unknown = flags.filter((flag) => !featureFlagByKey(flag));
  if (unknown.length > 0) {
    throw new BadRequestException(`Unknown feature flags: ${unknown.join(', ')}`);
  }
  if (stage === null && flags.length === 0) {
    throw new BadRequestException('A testing group needs a stage or at least one feature flag');
  }
  return { stage, flags: [...new Set(flags)] };
};

const toGroupDto = (group: TestingGroupRow): TestingGroupDto => ({
  id: group.id,
  name: group.name,
  description: group.description,
  stage: group.stage as TestingGroupStage | null,
  flags: group.flags,
  grantedFlags: featureFlagDefs()
    .filter((flag) => testingGroupGrants(group, flag))
    .map((flag) => flag.key),
  discordTesterRole: group.discordTesterRole,
  memberCount: Number(group.memberCount ?? 0),
  createdAt: group.createdAt,
  updatedAt: group.updatedAt,
});

const toInviteLinkDto = (link: Selectable<TestingGroupInviteLinkTable>): TestingGroupInviteLinkDto => {
  const inviteUrl = new URL('/testing-groups/join', env.WEB_BASE_URL);
  inviteUrl.searchParams.set('token', link.token);
  return {
    id: link.id,
    label: link.label,
    inviteUrl: inviteUrl.href,
    maxUses: link.maxUses,
    uses: link.uses,
    expiresAt: link.expiresAt,
    revokedAt: link.revokedAt,
    createdBy: link.createdBy,
    createdAt: link.createdAt,
  };
};
