import { EmailRepository } from '@common/server/email';
import { JwtRepository } from '@common/server/jwt';
import {
  LoggerRepository,
  LoggingExceptionFilter,
  LoggingInterceptor,
  OtelModule,
  WideContextRepository,
} from '@common/server/otel';
import { Module, Provider } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { KyselyModule } from 'nestjs-kysely';
import { ZodSerializerInterceptor, ZodValidationPipe } from 'nestjs-zod';
import { AnnouncementController } from 'src/controllers/api/announcement.controller.js';
import { ApiTokenController } from 'src/controllers/api/apiToken.controller.js';
import { AuthController } from 'src/controllers/api/auth.controller.js';
import { BackupNotificationController } from 'src/controllers/api/backupNotification.controller.js';
import { BillingController } from 'src/controllers/api/billing.controller.js';
import { ConnectionController } from 'src/controllers/api/connection.controller.js';
import { DiscordController } from 'src/controllers/api/discord.controller.js';
import { DiscordInternalController } from 'src/controllers/api/discordInternal.controller.js';
import { DiscordStorageOfferController } from 'src/controllers/api/discordStorageOffer.controller.js';
import { EmailPreferencesController } from 'src/controllers/api/emailPreferences.controller.js';
import { FamilyController } from 'src/controllers/api/family.controller.js';
import { MetaController } from 'src/controllers/api/meta.controller.js';
import { MetricsController } from 'src/controllers/api/metrics.controller.js';
import { RepositoryController } from 'src/controllers/api/repository.controller.js';
import { ResendWebhookController } from 'src/controllers/api/resendWebhook.controller.js';
import { SessionController } from 'src/controllers/api/session.controller.js';
import { SupportLogController } from 'src/controllers/api/supportLog.controller.js';
import { SupportLogInternalController } from 'src/controllers/api/supportLogInternal.controller.js';
import { TestingGroupController } from 'src/controllers/api/testingGroup.controller.js';
import { WebhookController } from 'src/controllers/api/webhook.controller.js';
import { apiEnv } from 'src/env.api.js';
import { AuthGuard } from 'src/middleware/auth.guard.js';
import { AnnouncementRepository } from 'src/repositories/announcement.repository.js';
import { ApiTokenRepository } from 'src/repositories/apiToken.repository.js';
import { ApiTokenCacheRepository } from 'src/repositories/apiTokenCache.repository.js';
import { BackupNotificationRepository } from 'src/repositories/backupNotification.repository.js';
import { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import { BillingCustomerRepository } from 'src/repositories/billingCustomer.repository.js';
import { BillingEntitlementRepository } from 'src/repositories/billingEntitlement.repository.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { BillingProviderStripeRepository } from 'src/repositories/billingProviderStripe.repository.js';
import { BillingSubscriptionRepository } from 'src/repositories/billingSubscription.repository.js';
import { BillingUsageRepository } from 'src/repositories/billingUsage.repository.js';
import { ConnectionRepository } from 'src/repositories/connection.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { DiscordRepository } from 'src/repositories/discord.repository.js';
import { EmailAudienceRepository } from 'src/repositories/emailAudience.repository.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { InviteCodeRepository } from 'src/repositories/inviteCode.repository.js';
import { OidcRepository } from 'src/repositories/oidc.repository.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { RepositoryMetricsRepository } from 'src/repositories/repositoryMetrics.repository.js';
import { RepositoryMetricsHistoryRepository } from 'src/repositories/repositoryMetricsHistory.repository.js';
import { RepositoryScheduleRepository } from 'src/repositories/repositorySchedule.repository.js';
import { SessionRepository } from 'src/repositories/session.repository.js';
import { SettingsRepository } from 'src/repositories/settings.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { StorageCreditRepository } from 'src/repositories/storageCredit.repository.js';
import { StorageOfferRepository } from 'src/repositories/storageOffer.repository.js';
import { SupportLogSessionRepository } from 'src/repositories/supportLogSession.repository.js';
import { TestingGroupRepository } from 'src/repositories/testingGroup.repository.js';
import { TicketRepository } from 'src/repositories/ticket.repository.js';
import { TopologyRepository } from 'src/repositories/topology.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { UserAllowlistRepository } from 'src/repositories/userAllowlist.repository.js';
import { WebhookRepository } from 'src/repositories/webhook.repository.js';
import { WebhookSenderRepository } from 'src/repositories/webhookSender.repository.js';
import { AnnouncementService } from 'src/services/api/announcement.service.js';
import { ApiTokenService } from 'src/services/api/apiToken.service.js';
import { AuthService } from 'src/services/api/auth.service.js';
import { BackupNotificationService } from 'src/services/api/backupNotification.service.js';
import { BillingCheckoutService } from 'src/services/api/billingCheckout.service.js';
import { ConnectionService } from 'src/services/api/connection.service.js';
import { DiscordService } from 'src/services/api/discord.service.js';
import { EmailPreferencesService } from 'src/services/api/emailPreferences.service.js';
import { FamilyService } from 'src/services/api/family.service.js';
import { MetaService } from 'src/services/api/meta.service.js';
import { MetricsService } from 'src/services/api/metrics.service.js';
import { RepositoryService } from 'src/services/api/repository.service.js';
import { SessionService } from 'src/services/api/session.service.js';
import { SupportLogService } from 'src/services/api/supportLog.service.js';
import { TestingGroupService } from 'src/services/api/testingGroup.service.js';
import { WebhookEndpointService } from 'src/services/api/webhookEndpoint.service.js';
import { BillingService } from 'src/services/billing.service.js';
import { BillingSubscriptionService } from 'src/services/billingSubscription.service.js';
import { BillingUsageService } from 'src/services/billingUsage.service.js';
import { DatabaseService } from 'src/services/database.service.js';
import { StorageOfferService } from 'src/services/storageOffer.service.js';
import { TopologyService } from 'src/services/topology.service.js';
import { WebhookService } from 'src/services/webhook.service.js';
import { getKyselyConfig } from 'src/utils/database.js';

export const imports = [KyselyModule.forRoot(getKyselyConfig()), ScheduleModule.forRoot()];

export const controllers = [
  AuthController,
  BillingController,
  DiscordStorageOfferController,
  MetaController,
  ConnectionController,
  FamilyController,
  DiscordController,
  DiscordInternalController,
  MetricsController,
  BackupNotificationController,
  RepositoryController,
  SupportLogController,
  SupportLogInternalController,
  TestingGroupController,
  AnnouncementController,
  EmailPreferencesController,
  ResendWebhookController,
  SessionController,
  ApiTokenController,
  WebhookController,
];

export const providers: Provider[] = [
  WideContextRepository,
  LoggerRepository,
  StorageRepository,
  BackupNotificationRepository,
  BillingAccountRepository,
  EmailRepository,
  {
    provide: JwtRepository,
    useFactory: () =>
      new JwtRepository({
        es256PrivateKey: apiEnv.JWT_PRIVATE_KEY,
        hybridPrivateKey: apiEnv.JWT_HYBRID_PRIVATE_KEY,
        expiresIn: apiEnv.JWT_EXPIRES_IN,
      }),
  },
  TopologyRepository,
  SettingsRepository,
  ConnectionRepository,
  DatabaseRepository,
  DiscordRepository,
  CryptoRepository,
  EmailAudienceRepository,
  EmailSuppressionRepository,
  OidcRepository,
  TicketRepository,
  UserRepository,
  UserAllowlistRepository,
  InviteCodeRepository,
  RepositoryRepository,
  RepositoryMetricsRepository,
  RepositoryMetricsHistoryRepository,
  RepositoryScheduleRepository,
  SessionRepository,
  ApiTokenRepository,
  ApiTokenCacheRepository,
  WebhookRepository,
  WebhookSenderRepository,
  SupportLogSessionRepository,
  TestingGroupRepository,
  AnnouncementRepository,
  BillingCustomerRepository,
  BillingEntitlementRepository,
  StorageOfferRepository,
  StorageOfferService,
  BillingSubscriptionRepository,
  StorageCreditRepository,
  BillingUsageRepository,
  { provide: BillingProviderRepository, useClass: BillingProviderStripeRepository },
  DatabaseService,
  MetaService,
  TopologyService,
  MetricsService,
  BackupNotificationService,
  RepositoryService,
  AuthService,
  ConnectionService,
  SessionService,
  ApiTokenService,
  WebhookService,
  WebhookEndpointService,
  FamilyService,
  DiscordService,
  SupportLogService,
  TestingGroupService,
  AnnouncementService,
  EmailPreferencesService,
  BillingService,
  BillingCheckoutService,
  BillingSubscriptionService,
  BillingUsageService,
  { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
  { provide: APP_INTERCEPTOR, useClass: ZodSerializerInterceptor },
  { provide: APP_GUARD, useClass: AuthGuard },
  { provide: APP_PIPE, useClass: ZodValidationPipe },
  { provide: APP_FILTER, useClass: LoggingExceptionFilter },
];

@Module({
  imports: [OtelModule, ...imports],
  controllers,
  providers,
})
export class ApiModule {}
