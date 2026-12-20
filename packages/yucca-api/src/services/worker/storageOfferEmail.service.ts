import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DatabaseLock } from 'src/enum.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { StorageOfferRepository } from 'src/repositories/storageOffer.repository.js';
import { StorageGrantEmailService } from 'src/services/storageGrantEmail.service.js';

const RETRY_MINUTES = [1, 5, 15, 60];

@Injectable()
export class StorageOfferEmailService {
  constructor(
    private readonly database: DatabaseRepository,
    private readonly offers: StorageOfferRepository,
    private readonly notifications: StorageGrantEmailService,
  ) {}

  @Cron(CronExpression.EVERY_30_SECONDS)
  async sendDue() {
    await this.database.tryWithLock(DatabaseLock.StorageOfferEmails, async () => {
      const due = await this.offers.dueEmails(new Date());
      for (const { id, emailAttempts } of due) {
        const recipient = await this.offers.emailRecipient(id, new Date());
        let nextAttempt: Date | null = null;
        if (recipient) {
          const { userId, email, disabled, emailTemplate, ...grant } = recipient;
          const status = await this.notifications.send({ id: userId, email, disabled }, grant, emailTemplate);
          const delay = RETRY_MINUTES[emailAttempts];
          if (status === 'failed' && delay !== undefined) {
            nextAttempt = new Date(Date.now() + delay * 60_000);
          }
        }
        await this.offers.recordEmailAttempt(id, nextAttempt);
      }
    });
  }
}
