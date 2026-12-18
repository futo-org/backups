import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DatabaseLock } from 'src/enum.js';
import { BillingCustomerRepository } from 'src/repositories/billingCustomer.repository.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { BillingUsageService } from 'src/services/billingUsage.service.js';

@Injectable()
export class BillingUsageJobService {
  constructor(
    private readonly usage: BillingUsageService,
    private readonly provider: BillingProviderRepository,
    private readonly database: DatabaseRepository,
    private readonly customers: BillingCustomerRepository,
  ) {}

  @Cron('0 0 1 * * *', { timeZone: 'UTC' })
  async runDailyJobs() {
    if (!this.provider.isEnabled()) {
      return;
    }

    await this.database.tryWithLock(DatabaseLock.BillingJobs, () => this.usage.runJobs(new Date()));
  }

  @Cron(CronExpression.EVERY_HOUR)
  async clearStaleConfirmedIps() {
    await this.customers.clearStaleConfirmedIps();
  }
}
