import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import {
  TestingGroupCreateRequestDto,
  TestingGroupGetResponseDto,
  TestingGroupInviteLinkCreateRequestDto,
  TestingGroupInviteLinkResponseDto,
  TestingGroupListResponseDto,
  TestingGroupMembersAddRequestDto,
  TestingGroupMembersAddResponseDto,
  TestingGroupResponseDto,
  TestingGroupUpdateRequestDto,
} from 'src/dto/admin/testingGroup.dto.js';
import { AuthDto } from 'src/dto/auth.dto.js';
import { Auth, AuthRoute } from 'src/middleware/adminAuth.guard.js';
import { TestingGroupService } from 'src/services/admin/testingGroup.service.js';

@Controller('/testing-groups')
export class TestingGroupController {
  constructor(private readonly testingGroups: TestingGroupService) {}

  @Get()
  @AuthRoute()
  @ApiOkResponse({ type: TestingGroupListResponseDto })
  listTestingGroups(): Promise<TestingGroupListResponseDto> {
    return this.testingGroups.list();
  }

  @Post()
  @AuthRoute()
  @ApiCreatedResponse({ type: TestingGroupResponseDto })
  createTestingGroup(
    @Auth() auth: AuthDto,
    @Body() dto: TestingGroupCreateRequestDto,
  ): Promise<TestingGroupResponseDto> {
    return this.testingGroups.create(auth, dto);
  }

  @Get('/:id')
  @AuthRoute()
  @ApiOkResponse({ type: TestingGroupGetResponseDto })
  getTestingGroup(@Param('id', ParseUUIDPipe) id: string): Promise<TestingGroupGetResponseDto> {
    return this.testingGroups.get(id);
  }

  @Patch('/:id')
  @AuthRoute()
  @ApiOkResponse({ type: TestingGroupResponseDto })
  updateTestingGroup(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TestingGroupUpdateRequestDto,
  ): Promise<TestingGroupResponseDto> {
    return this.testingGroups.update(auth, id, dto);
  }

  @Delete('/:id')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteTestingGroup(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.testingGroups.delete(auth, id);
  }

  @Post('/:id/members')
  @AuthRoute()
  @ApiCreatedResponse({ type: TestingGroupMembersAddResponseDto })
  addTestingGroupMembers(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TestingGroupMembersAddRequestDto,
  ): Promise<TestingGroupMembersAddResponseDto> {
    return this.testingGroups.addMembers(auth, id, dto);
  }

  @Delete('/:id/members/:userId')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  removeTestingGroupMember(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ): Promise<void> {
    return this.testingGroups.removeMember(auth, id, userId);
  }

  @Post('/:id/invite-links')
  @AuthRoute()
  @ApiCreatedResponse({ type: TestingGroupInviteLinkResponseDto })
  createTestingGroupInviteLink(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TestingGroupInviteLinkCreateRequestDto,
  ): Promise<TestingGroupInviteLinkResponseDto> {
    return this.testingGroups.createInviteLink(auth, id, dto);
  }

  @Delete('/:id/invite-links/:linkId')
  @AuthRoute()
  @ApiOkResponse({ type: TestingGroupInviteLinkResponseDto })
  revokeTestingGroupInviteLink(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('linkId', ParseUUIDPipe) linkId: string,
  ): Promise<TestingGroupInviteLinkResponseDto> {
    return this.testingGroups.revokeInviteLink(id, linkId);
  }
}
