import { LoggerRepository, MetricService } from '@common/server/otel';
import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Gauge } from '@opentelemetry/api';
import { env } from 'src/env.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { BillingSubscriptionRepository } from 'src/repositories/billingSubscription.repository.js';
import { BillingStatus } from 'src/schema/enum.js';

@Injectable()
export class BillingMetricsService implements OnApplicationBootstrap {
  private readonly openSubscriptions: Gauge;

  constructor(
    private logger: LoggerRepository,
    private subscriptions: BillingSubscriptionRepository,
    private provider: BillingProviderRepository,
    metricService: MetricService,
  ) {
    this.openSubscriptions = metricService.getGauge('billing_subscriptions', {
      description: 'Subscriptions that have not ended, by billing provider and status',
    });
  }

  async onApplicationBootstrap() {
    if (env.NODE_ENV === 'development') {
      await this.sync();
    }
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async sync() {
    const counts = await this.subscriptions.countOpenByStatus().catch((error: unknown) => {
      this.logger.error(error, 'Failed to count billing subscriptions; skipping');
      return null;
    });
    if (!counts) {
      return;
    }

    const providers = new Set([this.provider.name, ...counts.map((row) => row.provider)]);
    for (const provider of providers) {
      for (const status of Object.values(BillingStatus)) {
        const count = counts.find((row) => row.provider === provider && row.status === status)?.count ?? 0;
        this.openSubscriptions.record(count, { provider, status });
      }
    }
  }
}
