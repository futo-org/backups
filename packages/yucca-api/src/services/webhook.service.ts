import { LoggerRepository } from '@common/server/otel';
import { Injectable } from '@nestjs/common';
import { WebhookEventType } from 'src/enum.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { WebhookRepository } from 'src/repositories/webhook.repository.js';
import { WEBHOOK_TIMEOUT_MS, WebhookSenderRepository } from 'src/repositories/webhookSender.repository.js';
import { signSvixPayload } from 'src/utils/svix.js';

export const SUBSCRIBABLE_WEBHOOK_EVENTS = Object.values(WebhookEventType).filter(
  (type) => type !== WebhookEventType.Test,
);

export interface WebhookTarget {
  url: string;
  secret: string;
  previousSecret: string | null;
  previousSecretExpiresAt: Date | null;
}

export interface WebhookOutcome {
  ok: boolean;
  responseStatus: number | null;
  responseBody: string | null;
  error: string | null;
}

export const webhookPayload = (type: WebhookEventType, occurredAt: Date, data: Record<string, unknown>) => ({
  type,
  timestamp: occurredAt.toISOString(),
  data,
});

const describeError = (error: unknown) => {
  if (!(error instanceof Error)) {
    return String(error);
  }
  if (error.name === 'TimeoutError' || error.name === 'AbortError') {
    return `No response within ${WEBHOOK_TIMEOUT_MS / 1000}s`;
  }
  return error.message;
};

const signingSecrets = ({ secret, previousSecret, previousSecretExpiresAt }: WebhookTarget, now: Date) =>
  previousSecret && previousSecretExpiresAt && previousSecretExpiresAt > now ? [secret, previousSecret] : [secret];

@Injectable()
export class WebhookService {
  constructor(
    private readonly webhooks: WebhookRepository,
    private readonly sender: WebhookSenderRepository,
    private readonly crypto: CryptoRepository,
    private readonly logger: LoggerRepository,
  ) {}

  newMessageId() {
    return `msg_${this.crypto.randomHex(16)}`;
  }

  async publishRepositoryEvent(
    repositoryId: string,
    type: WebhookEventType,
    occurredAt: Date,
    data: Record<string, unknown> = {},
  ) {
    try {
      await this.queueRepositoryEvent(repositoryId, type, occurredAt, data);
    } catch (error) {
      this.logger.error(error, `Failed to queue the ${type} webhook`);
    }
  }

  async queueRepositoryEvent(
    repositoryId: string,
    type: WebhookEventType,
    occurredAt: Date,
    data: Record<string, unknown>,
    webhooks = this.webhooks,
  ) {
    const subject = await webhooks.getRepositorySubject(repositoryId, type);
    if (!subject) {
      return;
    }

    await webhooks.enqueue({
      userId: subject.userId,
      messageId: this.newMessageId(),
      eventType: type,
      payload: webhookPayload(type, occurredAt, {
        repository: { id: subject.repositoryId, name: subject.repositoryName },
        connection: { id: subject.connectionId, name: subject.connectionName, type: subject.connectionType },
        ...data,
      }),
    });
  }

  async send(target: WebhookTarget, messageId: string, payload: unknown, now = new Date()): Promise<WebhookOutcome> {
    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(now.getTime() / 1000));
    try {
      const { status, body: responseBody } = await this.sender.post(
        new URL(target.url),
        {
          'webhook-id': messageId,
          'webhook-timestamp': timestamp,
          'webhook-signature': signSvixPayload(signingSecrets(target, now), messageId, timestamp, body),
        },
        body,
      );
      const ok = status >= 200 && status < 300;
      return { ok, responseStatus: status, responseBody: responseBody || null, error: ok ? null : `HTTP ${status}` };
    } catch (error) {
      return { ok: false, responseStatus: null, responseBody: null, error: describeError(error) };
    }
  }
}
