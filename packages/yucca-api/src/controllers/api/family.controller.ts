import { FeatureFlags } from '@common/server';
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiQuery } from '@nestjs/swagger';
import { ZodSerializerDto } from 'nestjs-zod';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import {
  FamilyInviteCreateRequestDto,
  FamilyInviteCreateResponseDto,
  FamilyInvitePreviewDto,
  FamilyJoinRequestDto,
  FamilyResponseDto,
} from 'src/dto/api/family.dto.js';
import { Auth, AuthRoute, RequireFeature } from 'src/middleware/auth.guard.js';
import { FamilyService } from 'src/services/api/family.service.js';

@Controller('/family')
export class FamilyController {
  constructor(private readonly family: FamilyService) {}

  @Get()
  @AuthRoute()
  @ApiOkResponse({ type: FamilyResponseDto })
  @ZodSerializerDto(FamilyResponseDto)
  getFamily(@Auth() auth: AuthDto): Promise<FamilyResponseDto> {
    return this.family.get(auth);
  }

  @Post('/invites')
  @AuthRoute()
  @RequireFeature(FeatureFlags.families.key)
  @ApiCreatedResponse({ type: FamilyInviteCreateResponseDto })
  @ZodSerializerDto(FamilyInviteCreateResponseDto)
  createFamilyInvite(
    @Auth() auth: AuthDto,
    @Body() dto: FamilyInviteCreateRequestDto,
  ): Promise<FamilyInviteCreateResponseDto> {
    return this.family.invite(auth, dto);
  }

  @Delete('/invites/:id')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  revokeFamilyInvite(@Auth() auth: AuthDto, @Param('id') id: string): Promise<void> {
    return this.family.revokeInvite(auth, id);
  }

  @Get('/join')
  @ApiQuery({ name: 'token', type: String })
  @ApiOkResponse({ type: FamilyInvitePreviewDto })
  @ZodSerializerDto(FamilyInvitePreviewDto)
  getFamilyInvitePreview(@Query('token') token: string): Promise<FamilyInvitePreviewDto> {
    return this.family.preview(token ?? '');
  }

  @Post('/join')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  joinFamily(@Auth() auth: AuthDto, @Body() dto: FamilyJoinRequestDto): Promise<void> {
    return this.family.join(auth, dto.token);
  }

  @Delete('/members/:userId')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  removeFamilyMember(@Auth() auth: AuthDto, @Param('userId') userId: string): Promise<void> {
    return this.family.removeMember(auth, userId);
  }

  @Post('/leave')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  leaveFamily(@Auth() auth: AuthDto): Promise<void> {
    return this.family.leave(auth);
  }
}
