import { Controller, Headers, HttpCode, HttpStatus, Post, type RawBodyRequest, Req } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { type Request } from 'express';
import { EmailPreferencesService } from 'src/services/api/emailPreferences.service.js';

@Controller('/webhooks/resend')
@ApiExcludeController()
export class ResendWebhookController {
  constructor(private readonly preferences: EmailPreferencesService) {}

  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  receiveResendWebhook(
    @Req() request: RawBodyRequest<Request>,
    @Headers('svix-id') id?: string,
    @Headers('svix-timestamp') timestamp?: string,
    @Headers('svix-signature') signature?: string,
  ): Promise<void> {
    return this.preferences.handleResendWebhook({ id, timestamp, signature }, request.rawBody);
  }
}
