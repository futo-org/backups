import { LoggerRepository } from '@common/server/otel';
import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { WebhookRepository } from 'src/repositories/webhook.repository.js';
import { WebhookDeliveryStatus } from 'src/schema/enum.js';
import { WebhookService } from 'src/services/webhook.service.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const WEBHOOK_RETRY_DELAYS_MS = [5 * SECOND, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 5 * HOUR, 10 * HOUR, 10 * HOUR];
export const WEBHOOK_DISABLE_AFTER_FAILING_MS = 5 * DAY;
// A failing endpoint with work queued fails again within the longest retry delay; a longer silence ends the streak.
export const WEBHOOK_FAILING_STREAK_GAP_MS = Math.max(...WEBHOOK_RETRY_DELAYS_MS) + HOUR;
const WEBHOOK_RETENTION_MS = 30 * DAY;
const BATCH_SIZE = 50;
const LEASE_MS = 2 * MINUTE;

type Claimed = Awaited<ReturnType<WebhookRepository['claimDue']>>[number];

@Injectable()
export class WebhookDeliveryService {
  private running = false;

  constructor(
    private readonly webhooks: WebhookRepository,
    private readonly webhookService: WebhookService,
    private readonly logger: LoggerRepository,
  ) {}

  @Cron(CronExpression.EVERY_5_SECONDS)
  async deliverDue() {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      let claimed: Claimed[];
      do {
        claimed = await this.webhooks.claimDue(BATCH_SIZE, new Date(Date.now() + LEASE_MS));
        await Promise.all(claimed.map((delivery) => this.deliver(delivery)));
      } while (claimed.length === BATCH_SIZE);
    } catch (error) {
      this.logger.error(error, 'Failed to deliver webhooks');
    } finally {
      this.running = false;
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async pruneDeliveries() {
    const deleted = await this.webhooks.deleteFinishedBefore(new Date(Date.now() - WEBHOOK_RETENTION_MS));
    this.logger.info(`Pruned ${deleted} webhook deliveries`);
  }

  private async deliver(delivery: Claimed) {
    try {
      const outcome = await this.webhookService.send(delivery, delivery.messageId, delivery.payload);
      const now = new Date();
      if (outcome.ok) {
        const recorded = await this.webhooks.recordAttempt(delivery.id, delivery.attempts, {
          ...outcome,
          status: WebhookDeliveryStatus.Succeeded,
          nextAttemptAt: null,
        });
        if (recorded) {
          await this.webhooks.markHealthy(delivery.endpointId);
        }
        return;
      }

      const delay = WEBHOOK_RETRY_DELAYS_MS[delivery.attempts - 1];
      const recorded = await this.webhooks.recordAttempt(delivery.id, delivery.attempts, {
        ...outcome,
        status: delay === undefined ? WebhookDeliveryStatus.Failed : WebhookDeliveryStatus.Pending,
        nextAttemptAt: delay === undefined ? null : new Date(now.getTime() + delay),
      });
      if (!recorded) {
        return;
      }
      const disabled = await this.webhooks.markFailing(delivery.endpointId, now, {
        streakEndedBefore: new Date(now.getTime() - WEBHOOK_FAILING_STREAK_GAP_MS),
        disableIfFailingBefore: new Date(now.getTime() - WEBHOOK_DISABLE_AFTER_FAILING_MS),
      });
      if (disabled) {
        this.logger.warn(`Disabled webhook endpoint ${delivery.endpointId} after failing for 5 days`);
      }
    } catch (error) {
      this.logger.error(error, `Failed to record webhook delivery ${delivery.id}`);
    }
  }
}
