import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { TicketRepository } from 'src/repositories/ticket.repository.js';

@Injectable()
export class TicketCleanupService {
  constructor(private readonly tickets: TicketRepository) {}

  @Cron(CronExpression.EVERY_HOUR)
  deleteExpired() {
    return this.tickets.deleteExpired();
  }
}
