import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { AuthDto } from 'src/dto/admin/auth.dto.js';
import {
  EmailAudienceRequestDto,
  EmailAudienceResponseDto,
  EmailCampaignCreateRequestDto,
  EmailCampaignListQueryDto,
  EmailCampaignListResponseDto,
  EmailCampaignRecipientListQueryDto,
  EmailCampaignRecipientListResponseDto,
  EmailCampaignResponseDto,
  EmailCampaignSendRequestDto,
  EmailDraftRequestDto,
  EmailPreviewRequestDto,
  EmailPreviewResponseDto,
  EmailSuppressionCreateRequestDto,
  EmailSuppressionListQueryDto,
  EmailSuppressionListResponseDto,
  EmailSuppressionResponseDto,
  EmailTestRequestDto,
} from 'src/dto/admin/email.dto.js';
import { Auth, AuthRoute } from 'src/middleware/adminAuth.guard.js';
import { EmailService } from 'src/services/admin/email.service.js';

@Controller('/email')
export class EmailController {
  constructor(private readonly email: EmailService) {}

  @Post('/preview')
  @AuthRoute()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: EmailPreviewResponseDto })
  previewEmail(@Body() dto: EmailPreviewRequestDto): Promise<EmailPreviewResponseDto> {
    return this.email.preview(dto);
  }

  @Post('/test')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  sendTestEmail(@Body() dto: EmailTestRequestDto): Promise<void> {
    return this.email.sendTest(dto);
  }

  @Post('/audience')
  @AuthRoute()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: EmailAudienceResponseDto })
  resolveEmailAudience(@Body() dto: EmailAudienceRequestDto): Promise<EmailAudienceResponseDto> {
    return this.email.resolveAudience(dto.audience, dto.category);
  }

  @Get('/campaigns')
  @AuthRoute()
  @ApiOkResponse({ type: EmailCampaignListResponseDto })
  listEmailCampaigns(@Query() query: EmailCampaignListQueryDto): Promise<EmailCampaignListResponseDto> {
    return this.email.listCampaigns(query);
  }

  @Post('/campaigns')
  @AuthRoute()
  @ApiCreatedResponse({ type: EmailCampaignResponseDto })
  createEmailCampaign(
    @Auth() auth: AuthDto,
    @Body() dto: EmailCampaignCreateRequestDto,
  ): Promise<EmailCampaignResponseDto> {
    return this.email.createCampaign(auth, dto);
  }

  @Post('/drafts')
  @AuthRoute()
  @ApiCreatedResponse({ type: EmailCampaignResponseDto })
  createEmailDraft(@Auth() auth: AuthDto, @Body() dto: EmailDraftRequestDto): Promise<EmailCampaignResponseDto> {
    return this.email.saveDraft(auth, dto);
  }

  @Put('/campaigns/:id')
  @AuthRoute()
  @ApiOkResponse({ type: EmailCampaignResponseDto })
  updateEmailDraft(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EmailDraftRequestDto,
  ): Promise<EmailCampaignResponseDto> {
    return this.email.saveDraft(auth, dto, id);
  }

  @Post('/campaigns/:id/send')
  @AuthRoute()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: EmailCampaignResponseDto })
  sendEmailDraft(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EmailCampaignSendRequestDto,
  ): Promise<EmailCampaignResponseDto> {
    return this.email.sendDraft(id, dto);
  }

  @Post('/campaigns/:id/unschedule')
  @AuthRoute()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: EmailCampaignResponseDto })
  unscheduleEmailCampaign(@Param('id', ParseUUIDPipe) id: string): Promise<EmailCampaignResponseDto> {
    return this.email.unscheduleCampaign(id);
  }

  @Delete('/campaigns/:id')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteEmailCampaign(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.email.deleteCampaign(id);
  }

  @Get('/campaigns/:id')
  @AuthRoute()
  @ApiOkResponse({ type: EmailCampaignResponseDto })
  getEmailCampaign(@Param('id', ParseUUIDPipe) id: string): Promise<EmailCampaignResponseDto> {
    return this.email.getCampaign(id);
  }

  @Get('/campaigns/:id/recipients')
  @AuthRoute()
  @ApiOkResponse({ type: EmailCampaignRecipientListResponseDto })
  listEmailCampaignRecipients(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: EmailCampaignRecipientListQueryDto,
  ): Promise<EmailCampaignRecipientListResponseDto> {
    return this.email.listRecipients(id, query);
  }

  @Post('/campaigns/:id/retry')
  @AuthRoute()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: EmailCampaignResponseDto })
  retryEmailCampaign(@Param('id', ParseUUIDPipe) id: string): Promise<EmailCampaignResponseDto> {
    return this.email.retryCampaign(id);
  }

  @Get('/suppressions')
  @AuthRoute()
  @ApiOkResponse({ type: EmailSuppressionListResponseDto })
  listEmailSuppressions(@Query() query: EmailSuppressionListQueryDto): Promise<EmailSuppressionListResponseDto> {
    return this.email.listSuppressions(query);
  }

  @Post('/suppressions')
  @AuthRoute()
  @ApiCreatedResponse({ type: EmailSuppressionResponseDto })
  addEmailSuppression(
    @Auth() auth: AuthDto,
    @Body() dto: EmailSuppressionCreateRequestDto,
  ): Promise<EmailSuppressionResponseDto> {
    return this.email.addSuppression(auth, dto);
  }

  @Delete('/suppressions/:id')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  removeEmailSuppression(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.email.removeSuppression(id);
  }
}
