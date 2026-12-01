import { verifyUnsubscribeToken } from '@common/server/email';
import { LoggerRepository } from '@common/server/otel';
import { BadRequestException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { EmailSubscriptionDto, parseResendWebhookEvent } from 'src/dto/email.dto.js';
import { env } from 'src/env.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { SvixHeaders, verifySvixSignature } from 'src/utils/svix.js';

@Injectable()
export class EmailPreferencesService {
  constructor(
    private readonly suppressions: EmailSuppressionRepository,
    private readonly logger: LoggerRepository,
  ) {}

  async getSubscription(token: string): Promise<EmailSubscriptionDto> {
    const email = this.emailFor(token);
    const reasons = await this.suppressions.reasons(email);
    return { email, subscribed: !reasons.some((reason) => reason === 'unsubscribed' || reason === 'complained') };
  }

  async unsubscribe(token: string, source: string): Promise<void> {
    await this.suppressions.add(this.emailFor(token), 'unsubscribed', source);
  }

  async resubscribe(token: string): Promise<void> {
    await this.suppressions.remove(this.emailFor(token), ['unsubscribed', 'complained']);
  }

  async handleResendWebhook(headers: SvixHeaders, rawBody: Buffer | undefined): Promise<void> {
    if (!env.RESEND_WEBHOOK_SECRET) {
      throw new NotFoundException();
    }
    if (!rawBody || !verifySvixSignature(headers, rawBody, env.RESEND_WEBHOOK_SECRET)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    const event = parseResendWebhookEvent(JSON.parse(rawBody.toString('utf8')));
    const recipients = event.data?.to ?? [];
    if (event.type === 'email.complained') {
      for (const email of recipients) {
        await this.suppressions.add(email, 'complained', 'resend-webhook');
      }
    } else if (event.type === 'email.bounced' && event.data?.bounce?.type === 'Permanent') {
      for (const email of recipients) {
        await this.suppressions.add(email, 'bounced', 'resend-webhook', event.data.bounce.message ?? null);
      }
    } else {
      return;
    }
    this.logger.info({ type: event.type, count: recipients.length }, 'Recorded email suppressions from Resend');
  }

  private emailFor(token: string): string {
    if (!env.EMAIL_UNSUBSCRIBE_SECRET) {
      throw new NotFoundException('Email preferences are not configured');
    }
    const email = verifyUnsubscribeToken(token, env.EMAIL_UNSUBSCRIBE_SECRET);
    if (!email) {
      throw new BadRequestException('This unsubscribe link is invalid');
    }
    return email;
  }
}
