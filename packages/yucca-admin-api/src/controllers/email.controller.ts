import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { AuthDto } from 'src/dto/auth.dto.js';
import {
  EmailAudienceRequestDto,
  EmailAudienceResponseDto,
  EmailCampaignCreateRequestDto,
  EmailCampaignListQueryDto,
  EmailCampaignListResponseDto,
  EmailCampaignRecipientListQueryDto,
  EmailCampaignRecipientListResponseDto,
  EmailCampaignResponseDto,
  EmailPreviewRequestDto,
  EmailPreviewResponseDto,
  EmailTestRequestDto,
} from 'src/dto/email.dto.js';
import { Auth, AuthRoute } from 'src/middleware/auth.guard.js';
import { EmailService } from 'src/services/email.service.js';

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
    return this.email.resolveAudience(dto.audience);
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
}
