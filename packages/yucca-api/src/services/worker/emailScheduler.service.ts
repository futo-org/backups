import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { EmailService } from 'src/services/email.service.js';

@Injectable()
export class EmailSchedulerService {
  constructor(private readonly email: EmailService) {}

  @Cron(CronExpression.EVERY_30_SECONDS)
  sendDueCampaigns() {
    return this.email.runDueCampaigns();
  }
}
