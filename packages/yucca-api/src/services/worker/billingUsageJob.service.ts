import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DatabaseLock } from 'src/enum.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { BillingUsageService } from 'src/services/billingUsage.service.js';

@Injectable()
export class BillingUsageJobService {
  constructor(
    private readonly usage: BillingUsageService,
    private readonly provider: BillingProviderRepository,
    private readonly database: DatabaseRepository,
  ) {}

  @Cron('0 0 1 * * *', { timeZone: 'UTC' })
  async runDailyJobs() {
    if (!this.provider.isEnabled()) {
      return;
    }

    await this.database.tryWithLock(DatabaseLock.BillingJobs, () => this.usage.runJobs(new Date()));
  }
}
