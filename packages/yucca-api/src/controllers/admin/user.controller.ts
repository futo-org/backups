import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import {
  StorageCreditIssueDto,
  StorageCreditResultDto,
  UserBillingCancelDto,
  UserBillingEntitlementCreateDto,
  UserBillingEntitlementCreatedDto,
  UserBillingEntitlementsDto,
  UserBillingProviderUrlDto,
  UserBillingReasonDto,
  UserBillingResponseDto,
} from 'src/dto/admin/billing.dto.js';
import { ConnectionListResponseDto } from 'src/dto/admin/connection.dto.js';
import { UserFamilyLiftWaitRequestDto, UserFamilyResponseDto } from 'src/dto/admin/family.dto.js';
import {
  FeatureOverrideDto,
  FeatureOverrideSetRequestDto,
  UserFeaturesResponseDto,
} from 'src/dto/admin/features.dto.js';
import { SessionListResponseDto } from 'src/dto/admin/session.dto.js';
import { SupportLogSessionListResponseDto } from 'src/dto/admin/supportLog.dto.js';
import {
  UserAccountDeletionRequestDto,
  UserDiscordLinkDto,
  UserDiscordLinkRequestDto,
  UserGetResponseDto,
  UserListQueryDto,
  UserListResponseDto,
  UserUpdateRequestDto,
  UserUpdateResponseDto,
} from 'src/dto/admin/user.dto.js';
import { AuthDto } from 'src/dto/auth.dto.js';
import { Auth, AuthRoute } from 'src/middleware/adminAuth.guard.js';
import { BillingRepository } from 'src/repositories/billing.repository.js';
import { ConnectionRepository } from 'src/repositories/connection.repository.js';
import { SupportLogSessionRepository } from 'src/repositories/supportLogSession.repository.js';
import { BillingAdminService } from 'src/services/admin/billingAdmin.service.js';
import { BillingEntitlementService } from 'src/services/admin/billingEntitlement.service.js';
import { FeaturesService } from 'src/services/admin/features.service.js';
import { SessionService } from 'src/services/admin/session.service.js';
import { UserService } from 'src/services/admin/user.service.js';

@Controller('/user')
export class UserController {
  constructor(
    private readonly user: UserService,
    private readonly session: SessionService,
    private readonly features: FeaturesService,
    private readonly connections: ConnectionRepository,
    private readonly supportLogSessions: SupportLogSessionRepository,
    private readonly billing: BillingRepository,
    private readonly billingAdmin: BillingAdminService,
    private readonly billingEntitlements: BillingEntitlementService,
  ) {}

  @Get()
  @AuthRoute()
  @ApiOkResponse({ type: UserListResponseDto })
  listUsers(@Query() query: UserListQueryDto): Promise<UserListResponseDto> {
    return this.user.list(query);
  }

  @Get('/:id')
  @AuthRoute()
  @ApiOkResponse({ type: UserGetResponseDto })
  getUser(@Param('id') id: string): Promise<UserGetResponseDto> {
    return this.user.get(id);
  }

  @Patch('/:id')
  @AuthRoute()
  @ApiOkResponse({ type: UserUpdateResponseDto })
  updateUser(@Param('id') id: string, @Body() dto: UserUpdateRequestDto): Promise<UserUpdateResponseDto> {
    return this.user.update(id, dto);
  }

  @Delete('/:id')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteUser(@Param('id') id: string): Promise<void> {
    return this.user.delete(id);
  }

  @Post('/:id/account-deletion')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteUserAccount(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UserAccountDeletionRequestDto,
  ): Promise<void> {
    return this.user.deleteAccount(auth, id, dto);
  }

  @Put('/:id/discord')
  @AuthRoute()
  @ApiOkResponse({ type: UserDiscordLinkDto })
  linkUserDiscord(@Param('id') id: string, @Body() dto: UserDiscordLinkRequestDto): Promise<UserDiscordLinkDto> {
    return this.user.linkDiscord(id, dto);
  }

  @Delete('/:id/discord')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  unlinkUserDiscord(@Param('id') id: string): Promise<void> {
    return this.user.unlinkDiscord(id);
  }

  @Get('/:userId/session')
  @AuthRoute()
  @ApiOkResponse({ type: SessionListResponseDto })
  listUserSessions(@Param('userId') userId: string): Promise<SessionListResponseDto> {
    return this.session.listForUser(userId);
  }

  @Delete('/:userId/session')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteUserSessions(@Param('userId') userId: string): Promise<void> {
    return this.session.deleteForUser(userId);
  }

  @Get('/:id/features')
  @AuthRoute()
  @ApiOkResponse({ type: UserFeaturesResponseDto })
  getUserFeatures(@Param('id') id: string): Promise<UserFeaturesResponseDto> {
    return this.features.getForUser(id);
  }

  @Put('/:id/features/:flag')
  @AuthRoute()
  @ApiOkResponse({ type: FeatureOverrideDto })
  setUserFeature(
    @Auth() auth: AuthDto,
    @Param('id') id: string,
    @Param('flag') flag: string,
    @Body() dto: FeatureOverrideSetRequestDto,
  ): Promise<FeatureOverrideDto> {
    return this.features.set(auth, id, flag, dto);
  }

  @Delete('/:id/features/:flag')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  clearUserFeature(@Auth() auth: AuthDto, @Param('id') id: string, @Param('flag') flag: string): Promise<void> {
    return this.features.clear(auth, id, flag);
  }

  @Get('/:id/connections')
  @AuthRoute()
  @ApiOkResponse({ type: ConnectionListResponseDto })
  async listUserConnections(@Param('id') id: string): Promise<ConnectionListResponseDto> {
    return { connections: await this.connections.getByUser(id) };
  }

  @Get('/:id/billing')
  @AuthRoute()
  @ApiOkResponse({ type: UserBillingResponseDto })
  getUserBilling(@Param('id', ParseUUIDPipe) id: string): Promise<UserBillingResponseDto> {
    return this.billing.getByUser(id);
  }

  @Post('/:id/billing/provider-url')
  @AuthRoute()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: UserBillingProviderUrlDto })
  createUserBillingProviderUrl(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) userId: string,
    @Body() { reason }: UserBillingReasonDto,
  ): Promise<UserBillingProviderUrlDto> {
    return this.billingAdmin.getProviderUrl({ userId, staffSub: auth.sub, reason });
  }

  @Post('/:id/billing/resync')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  resyncUserBilling(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) userId: string,
    @Body() { reason }: UserBillingReasonDto,
  ): Promise<void> {
    return this.billingAdmin.resync({ userId, staffSub: auth.sub, reason });
  }

  @Post('/:id/billing/cancel')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  cancelUserBilling(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) userId: string,
    @Body() { reason, immediately }: UserBillingCancelDto,
  ): Promise<void> {
    return this.billingAdmin.cancel({ userId, staffSub: auth.sub, reason, immediately });
  }

  @Post('/:id/billing/reactivate')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  reactivateUserBilling(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) userId: string,
    @Body() { reason }: UserBillingReasonDto,
  ): Promise<void> {
    return this.billingAdmin.reactivate({ userId, staffSub: auth.sub, reason });
  }

  @Post('/:id/billing/statements/:invoiceId/resend')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  resendUserBillingStatement(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) userId: string,
    @Param('invoiceId') invoiceId: string,
    @Body() { reason }: UserBillingReasonDto,
  ): Promise<void> {
    return this.billingAdmin.resendStatement({ userId, staffSub: auth.sub, reason, invoiceId });
  }

  @Post('/:id/billing/credits')
  @AuthRoute()
  @ApiCreatedResponse({ type: StorageCreditResultDto })
  issueStorageCredits(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StorageCreditIssueDto,
  ): Promise<StorageCreditResultDto> {
    return this.billingEntitlements.issueStorageCredits(auth, id, dto);
  }

  @Post('/:id/billing/credits/:creditId/revoke')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  revokeStorageCredits(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('creditId', ParseUUIDPipe) creditId: string,
  ) {
    return this.billingEntitlements.revokeStorageCredits(auth, id, creditId);
  }

  @Get('/:id/billing/entitlements')
  @AuthRoute()
  @ApiOkResponse({ type: UserBillingEntitlementsDto })
  getUserBillingEntitlements(@Param('id', ParseUUIDPipe) id: string): Promise<UserBillingEntitlementsDto> {
    return this.billingEntitlements.getUserEntitlements(id);
  }

  @Post('/:id/billing/entitlements')
  @AuthRoute()
  @ApiCreatedResponse({ type: UserBillingEntitlementCreatedDto })
  addUserBillingEntitlement(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UserBillingEntitlementCreateDto,
  ): Promise<UserBillingEntitlementCreatedDto> {
    return this.billingEntitlements.addUserEntitlement(auth, id, dto);
  }

  @Get('/:id/family')
  @AuthRoute()
  @ApiOkResponse({ type: UserFamilyResponseDto })
  getUserFamily(@Param('id') id: string): Promise<UserFamilyResponseDto> {
    return this.user.getFamily(id);
  }

  @Post('/:id/family/rejoin-wait/lift')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  liftUserFamilyRejoinWait(
    @Auth() auth: AuthDto,
    @Param('id') id: string,
    @Body() dto: UserFamilyLiftWaitRequestDto,
  ): Promise<void> {
    return this.user.liftFamilyWait(auth, id, dto);
  }

  @Get('/:id/support-log-sessions')
  @AuthRoute()
  @ApiOkResponse({ type: SupportLogSessionListResponseDto })
  async listUserSupportLogSessions(@Param('id') id: string): Promise<SupportLogSessionListResponseDto> {
    return { sessions: await this.supportLogSessions.getByUser(id) };
  }
}
