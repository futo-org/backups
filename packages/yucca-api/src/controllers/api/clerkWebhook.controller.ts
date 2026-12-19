import { Controller, Headers, HttpCode, HttpStatus, Post, type RawBodyRequest, Req } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { type Request } from 'express';
import { ClerkWebhookService } from 'src/services/api/clerkWebhook.service.js';

@Controller('/webhooks/clerk')
@ApiExcludeController()
export class ClerkWebhookController {
  constructor(private readonly clerkWebhook: ClerkWebhookService) {}

  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  receiveClerkWebhook(
    @Req() request: RawBodyRequest<Request>,
    @Headers('svix-id') id?: string,
    @Headers('svix-timestamp') timestamp?: string,
    @Headers('svix-signature') signature?: string,
  ): Promise<void> {
    return this.clerkWebhook.handleWebhook({ id, timestamp, signature }, request.rawBody);
  }
}
