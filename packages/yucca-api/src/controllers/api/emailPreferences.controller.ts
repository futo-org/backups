import { Controller, Get, HttpCode, HttpStatus, Post, Query, Res } from '@nestjs/common';
import { ApiFoundResponse, ApiOkResponse } from '@nestjs/swagger';
import { type Response } from 'express';
import { EmailSubscriptionDto, EmailTokenQueryDto } from 'src/dto/api/email.dto.js';
import { EmailPreferencesService } from 'src/services/api/emailPreferences.service.js';

@Controller('/email')
export class EmailPreferencesController {
  constructor(private readonly preferences: EmailPreferencesService) {}

  @Get('/unsubscribe')
  @ApiFoundResponse({
    description: 'Redirects to the web confirmation page; unsubscribing needs the POST',
    headers: { Location: { description: '/unsubscribe?token=…', schema: { type: 'string' } } },
  })
  openUnsubscribePage(@Query() { token }: EmailTokenQueryDto, @Res() response: Response) {
    response.redirect(HttpStatus.FOUND, `/unsubscribe?token=${encodeURIComponent(token)}`);
  }

  @Post('/unsubscribe')
  @HttpCode(HttpStatus.OK)
  unsubscribeEmail(@Query() { token }: EmailTokenQueryDto): Promise<void> {
    return this.preferences.unsubscribe(token, 'link');
  }

  @Post('/resubscribe')
  @HttpCode(HttpStatus.NO_CONTENT)
  resubscribeEmail(@Query() { token }: EmailTokenQueryDto): Promise<void> {
    return this.preferences.resubscribe(token);
  }

  @Get('/subscription')
  @ApiOkResponse({ type: EmailSubscriptionDto })
  getEmailSubscription(@Query() { token }: EmailTokenQueryDto): Promise<EmailSubscriptionDto> {
    return this.preferences.getSubscription(token);
  }
}
