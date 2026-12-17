import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiQuery } from '@nestjs/swagger';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import {
  TestingGroupInvitePreviewDto,
  TestingGroupJoinRequestDto,
  TestingGroupJoinResponseDto,
} from 'src/dto/api/testingGroup.dto.js';
import { Auth, AuthRoute } from 'src/middleware/auth.guard.js';
import { TestingGroupService } from 'src/services/api/testingGroup.service.js';

@Controller('/testing-groups')
export class TestingGroupController {
  constructor(private readonly testingGroups: TestingGroupService) {}

  @Get('/join')
  @ApiQuery({ name: 'token', type: String })
  @ApiOkResponse({ type: TestingGroupInvitePreviewDto })
  getTestingGroupInvitePreview(@Query('token') token: string): Promise<TestingGroupInvitePreviewDto> {
    return this.testingGroups.preview(token ?? '');
  }

  @Post('/join')
  @AuthRoute()
  @ApiCreatedResponse({ type: TestingGroupJoinResponseDto })
  joinTestingGroup(
    @Auth() auth: AuthDto,
    @Body() dto: TestingGroupJoinRequestDto,
  ): Promise<TestingGroupJoinResponseDto> {
    return this.testingGroups.join(auth, dto.token);
  }
}
