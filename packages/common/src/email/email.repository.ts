import { Injectable } from '@nestjs/common';
import { setTimeout as sleep } from 'node:timers/promises';
import z from 'zod';
import { LoggerRepository } from '../otel/logger.repository.js';
import { emailEnv } from './env.js';

export interface EmailMessage {
  to: string;
  subject: string;
  htmlBody: string;
  textBody: string;
  tag?: string;
  headers?: Record<string, string>;
}

export interface EmailSendOptions {
  idempotencyKey?: string;
}

export interface EmailSendResult {
  to: string;
  errorCode: number;
  message: string;
}

const sendResponseSchema = z.object({ id: z.string() });
const batchResponseSchema = z.object({ data: z.array(sendResponseSchema) });

// Resend accepts at most 100 emails per batch, and rejects or accepts a batch
// as a whole: a 2xx means every email in it was queued.
const BATCH_LIMIT = 100;
const MAX_ATTEMPTS = 4;
const RATE_LIMITED = 429;

// Module scope, not instance: every sender in the process shares one Resend budget.
let nextRequestAt = 0;

const reserveRequestSlot = async (signal?: AbortSignal) => {
  signal?.throwIfAborted();
  const now = Date.now();
  const slot = Math.max(now, nextRequestAt);
  nextRequestAt = slot + emailEnv.RESEND_MIN_REQUEST_INTERVAL_MS;
  if (slot > now) {
    await sleep(slot - now, undefined, { signal });
  }
};

const retryDelayMs = (response: Response, attempt: number) => {
  const retryAfterSeconds = Number(response.headers.get('retry-after') ?? Number.NaN);
  return Number.isFinite(retryAfterSeconds) ? retryAfterSeconds * 1000 : attempt * 1000;
};

class ResendError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

@Injectable()
export class EmailRepository {
  constructor(private logger: LoggerRepository) {}

  isEnabled(): boolean {
    return Boolean(emailEnv.RESEND_API_KEY);
  }

  async send(
    message: EmailMessage,
    { idempotencyKey, signal }: EmailSendOptions & { signal?: AbortSignal } = {},
  ): Promise<void> {
    if (!emailEnv.RESEND_API_KEY) {
      this.logSkipped([message]);
      return;
    }

    sendResponseSchema.parse(await this.request('/emails', toResendMessage(message), idempotencyKey, signal));
  }

  async sendBatch(messages: EmailMessage[], { idempotencyKey }: EmailSendOptions = {}): Promise<EmailSendResult[]> {
    if (messages.length === 0) {
      return [];
    }

    if (!emailEnv.RESEND_API_KEY) {
      this.logSkipped(messages);
      return messages.map((message) => ({ to: message.to, errorCode: 0, message: 'Email sending disabled' }));
    }

    const results: EmailSendResult[] = [];
    for (let offset = 0; offset < messages.length; offset += BATCH_LIMIT) {
      const chunk = messages.slice(offset, offset + BATCH_LIMIT);
      try {
        const { data } = batchResponseSchema.parse(
          await this.request(
            '/emails/batch',
            chunk.map((message) => toResendMessage(message)),
            idempotencyKey && `${idempotencyKey}/${offset / BATCH_LIMIT}`,
          ),
        );
        if (data.length !== chunk.length) {
          throw new Error(`Resend queued ${data.length} of ${chunk.length} batched emails`);
        }
        results.push(...chunk.map((message, i) => ({ to: message.to, errorCode: 0, message: data[i]!.id })));
      } catch (error) {
        // Earlier chunks are already queued: report only this chunk as failed
        // rather than throwing their results away, so a retry doesn't resend them.
        this.logger.error(error, `Resend rejected a batch of ${chunk.length} emails`);
        const errorCode = error instanceof ResendError ? error.status : 1;
        results.push(...chunk.map((message) => ({ to: message.to, errorCode, message: `${error}` })));
      }
    }
    return results;
  }

  private logSkipped(messages: EmailMessage[]): void {
    this.logger.info(
      { to: messages.map((message) => message.to), subject: messages[0]?.subject },
      'RESEND_API_KEY is not set — skipping email send',
    );
  }

  private async request(path: string, body: unknown, idempotencyKey?: string, signal?: AbortSignal): Promise<unknown> {
    for (let attempt = 1; ; attempt++) {
      await reserveRequestSlot(signal);
      const response = await fetch(new URL(path, emailEnv.RESEND_API_URL), {
        method: 'POST',
        signal: signal ?? null,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${emailEnv.RESEND_API_KEY!}`,
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        },
        body: JSON.stringify(body),
      });
      if (response.status === RATE_LIMITED && attempt < MAX_ATTEMPTS) {
        this.logger.warn({ path, attempt }, 'Resend rate limited the request; retrying');
        await sleep(retryDelayMs(response, attempt), undefined, { signal });
        continue;
      }
      return await this.parse(path, response);
    }
  }

  private async parse(path: string, response: Response): Promise<unknown> {
    if (!response.ok) {
      throw new ResendError(
        response.status,
        `Resend ${path} failed: ${response.status} ${response.statusText} — ${await response.text()}`,
      );
    }
    return response.json();
  }
}

const toResendMessage = (message: EmailMessage) => ({
  from: emailEnv.EMAIL_FROM_ADDRESS,
  to: [message.to],
  subject: message.subject,
  html: message.htmlBody,
  text: message.textBody,
  ...(message.tag === undefined ? {} : { tags: [{ name: 'category', value: message.tag }] }),
  ...(message.headers === undefined ? {} : { headers: message.headers }),
});
