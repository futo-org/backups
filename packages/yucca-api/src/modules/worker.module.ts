import { EmailRepository } from '@common/server/email';
import { LoggerRepository, LoggingInterceptor, OtelModule, WideContextRepository } from '@common/server/otel';
import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { KyselyModule } from 'nestjs-kysely';
import { BetaInvitesRepository } from 'src/repositories/betaInvites.repository.js';
import { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import { BillingCustomerRepository } from 'src/repositories/billingCustomer.repository.js';
import { BillingEntitlementRepository } from 'src/repositories/billingEntitlement.repository.js';
import { BillingMetricsRepository } from 'src/repositories/billingMetrics.repository.js';
import { BillingNoticeRepository } from 'src/repositories/billingNotice.repository.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { BillingProviderStripeRepository } from 'src/repositories/billingProviderStripe.repository.js';
import { BillingSubscriptionRepository } from 'src/repositories/billingSubscription.repository.js';
import { BillingUsageRepository } from 'src/repositories/billingUsage.repository.js';
import { ConnectionMetricsRepository } from 'src/repositories/connectionMetrics.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { EmailAudienceRepository } from 'src/repositories/emailAudience.repository.js';
import { EmailCampaignRepository } from 'src/repositories/emailCampaign.repository.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { InviteCodeRepository } from 'src/repositories/inviteCode.repository.js';
import { MeterRepository } from 'src/repositories/meter.repository.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { RepositoryScheduleRepository } from 'src/repositories/repositorySchedule.repository.js';
import { RgwFleetRepository } from 'src/repositories/rgwFleet.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { StorageCreditRepository } from 'src/repositories/storageCredit.repository.js';
import { StorageOfferRepository } from 'src/repositories/storageOffer.repository.js';
import { TestingGroupRepository } from 'src/repositories/testingGroup.repository.js';
import { TicketRepository } from 'src/repositories/ticket.repository.js';
import { TopologyRepository } from 'src/repositories/topology.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { UserAllowlistRepository } from 'src/repositories/userAllowlist.repository.js';
import { WebhookRepository } from 'src/repositories/webhook.repository.js';
import { WebhookSenderRepository } from 'src/repositories/webhookSender.repository.js';
import { BillingService } from 'src/services/billing.service.js';
import { BillingSubscriptionService } from 'src/services/billingSubscription.service.js';
import { BillingUsageService } from 'src/services/billingUsage.service.js';
import { DatabaseService } from 'src/services/database.service.js';
import { EmailService } from 'src/services/email.service.js';
import { StorageGrantEmailService } from 'src/services/storageGrantEmail.service.js';
import { TopologyService } from 'src/services/topology.service.js';
import { WebhookService } from 'src/services/webhook.service.js';
import { BackupOverdueService } from 'src/services/worker/backupOverdue.service.js';
import { BetaInvitesService } from 'src/services/worker/betaInvites.service.js';
import { BillingMetricsService } from 'src/services/worker/billingMetrics.service.js';
import { BillingNoticeService } from 'src/services/worker/billingNotice.service.js';
import { BillingUsageJobService } from 'src/services/worker/billingUsageJob.service.js';
import { EmailSchedulerService } from 'src/services/worker/emailScheduler.service.js';
import { InviteMetricsService } from 'src/services/worker/inviteMetrics.service.js';
import { MetricsService } from 'src/services/worker/metrics.service.js';
import { StorageOfferEmailService } from 'src/services/worker/storageOfferEmail.service.js';
import { TicketCleanupService } from 'src/services/worker/ticketCleanup.service.js';
import { WebhookDeliveryService } from 'src/services/worker/webhookDelivery.service.js';
import { getKyselyConfig } from 'src/utils/database.js';

export const imports = [KyselyModule.forRoot(getKyselyConfig()), ScheduleModule.forRoot()];

export const providers = [
  WideContextRepository,
  LoggerRepository,
  StorageRepository,
  TopologyRepository,
  RgwFleetRepository,
  MeterRepository,
  RepositoryRepository,
  ConnectionMetricsRepository,
  UserAllowlistRepository,
  InviteCodeRepository,
  BetaInvitesRepository,
  BetaInvitesService,
  MetricsService,
  InviteMetricsService,
  TopologyService,
  DatabaseRepository,
  DatabaseService,
  UserRepository,
  BillingAccountRepository,
  BillingCustomerRepository,
  BillingEntitlementRepository,
  BillingSubscriptionRepository,
  StorageCreditRepository,
  BillingUsageRepository,
  { provide: BillingProviderRepository, useClass: BillingProviderStripeRepository },
  BillingService,
  BillingSubscriptionService,
  BillingUsageService,
  BillingUsageJobService,
  BillingMetricsRepository,
  BillingMetricsService,
  BillingNoticeRepository,
  BillingNoticeService,
  EmailRepository,
  EmailAudienceRepository,
  EmailCampaignRepository,
  EmailSuppressionRepository,
  EmailService,
  EmailSchedulerService,
  StorageGrantEmailService,
  StorageOfferEmailService,
  StorageOfferRepository,
  TestingGroupRepository,
  TicketRepository,
  TicketCleanupService,
  RepositoryScheduleRepository,
  BackupOverdueService,
  CryptoRepository,
  WebhookRepository,
  WebhookSenderRepository,
  WebhookService,
  WebhookDeliveryService,
  { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
];

@Module({
  imports: [OtelModule, ...imports],
  providers,
})
export class WorkerModule {}
