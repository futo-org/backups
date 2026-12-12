import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { AuthDto } from 'src/dto/admin/auth.dto.js';
import {
  FeatureEnableBatchRequestDto,
  FeatureEnableBatchResponseDto,
  FeatureFlagListResponseDto,
  FeatureUsersResponseDto,
} from 'src/dto/admin/features.dto.js';
import { Auth, AuthRoute } from 'src/middleware/adminAuth.guard.js';
import { FeaturesService } from 'src/services/admin/features.service.js';

@Controller('/features')
export class FeaturesController {
  constructor(private readonly features: FeaturesService) {}

  @Get()
  @AuthRoute()
  @ApiOkResponse({ type: FeatureFlagListResponseDto })
  listFeatures(): Promise<FeatureFlagListResponseDto> {
    return this.features.list();
  }

  @Get('/:flag/users')
  @AuthRoute()
  @ApiOkResponse({ type: FeatureUsersResponseDto })
  listFeatureUsers(@Param('flag') flag: string): Promise<FeatureUsersResponseDto> {
    return this.features.listUsers(flag);
  }

  @Post('/:flag/enable-batch')
  @AuthRoute()
  @ApiCreatedResponse({ type: FeatureEnableBatchResponseDto })
  enableFeatureBatch(
    @Auth() auth: AuthDto,
    @Param('flag') flag: string,
    @Body() dto: FeatureEnableBatchRequestDto,
  ): Promise<FeatureEnableBatchResponseDto> {
    return this.features.enableBatch(auth, flag, dto);
  }
}
