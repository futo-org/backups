import { LoggerRepository } from '@common/server/otel';
import { Injectable, NotFoundException } from '@nestjs/common';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { TestingGroupInvitePreviewDto, TestingGroupJoinResponseDto } from 'src/dto/api/testingGroup.dto.js';
import { TestingGroupRepository } from 'src/repositories/testingGroup.repository.js';

class TestingGroupInviteNotFoundException extends NotFoundException {
  constructor() {
    super('This testing group invite is invalid, expired or used up');
  }
}

@Injectable()
export class TestingGroupService {
  constructor(
    private readonly testingGroups: TestingGroupRepository,
    private readonly logger: LoggerRepository,
  ) {}

  async preview(token: string): Promise<TestingGroupInvitePreviewDto> {
    const group = token ? await this.testingGroups.getUsableLink(token) : undefined;
    if (!group) {
      throw new TestingGroupInviteNotFoundException();
    }
    return { name: group.name, description: group.description };
  }

  async join(auth: AuthDto, token: string): Promise<TestingGroupJoinResponseDto> {
    const result = await this.testingGroups.join(token, auth.id);
    if (result === 'invalid') {
      throw new TestingGroupInviteNotFoundException();
    }
    if (result === 'joined') {
      this.logger.info(`User ${auth.id} joined a testing group through an invite link`);
    }
    return { alreadyMember: result === 'already-member' };
  }
}
