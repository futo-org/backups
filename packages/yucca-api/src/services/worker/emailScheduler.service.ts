import { LoggerRepository } from '@common/server/otel';
import { Injectable, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { env } from 'src/env.js';
import { EmailService } from 'src/services/email.service.js';

@Injectable()
export class EmailSchedulerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private scheduler?: NodeJS.Timeout;

  constructor(
    private readonly email: EmailService,
    private readonly logger: LoggerRepository,
  ) {}

  onApplicationBootstrap() {
    if (env.EMAIL_SCHEDULER_INTERVAL_MS > 0) {
      this.scheduler = setInterval(() => {
        this.email.runDueCampaigns().catch((error: unknown) => this.logger.error(error, 'Email scheduler tick failed'));
      }, env.EMAIL_SCHEDULER_INTERVAL_MS);
      this.scheduler.unref();
    }
  }

  onApplicationShutdown() {
    clearInterval(this.scheduler);
  }
}
