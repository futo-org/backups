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
import { AuthController } from './controllers/auth.controller.js';
import { BackupNotificationController } from './controllers/backupNotification.controller.js';
import { BillingController } from './controllers/billing.controller.js';
import { ConnectionController } from './controllers/connection.controller.js';
import { DiscordController } from './controllers/discord.controller.js';
import { DiscordInternalController } from './controllers/discordInternal.controller.js';
import { EmailPreferencesController } from './controllers/emailPreferences.controller.js';
import { FamilyController } from './controllers/family.controller.js';
import { MetaController } from './controllers/meta.controller.js';
import { MetricsController } from './controllers/metrics.controller.js';
import { RepositoryController } from './controllers/repository.controller.js';
import { ResendWebhookController } from './controllers/resendWebhook.controller.js';
import { SupportLogController } from './controllers/supportLog.controller.js';
import { SupportLogInternalController } from './controllers/supportLogInternal.controller.js';
import { env } from './env.js';
import { AuthGuard } from './middleware/auth.guard.js';
import { BackupNotificationRepository } from './repositories/backupNotification.repository.js';
import { BillingAccountRepository } from './repositories/billingAccount.repository.js';
import { BillingCustomerRepository } from './repositories/billingCustomer.repository.js';
import { BillingProviderRepository } from './repositories/billingProvider.repository.js';
import { BillingProviderStripeRepository } from './repositories/billingProviderStripe.repository.js';
import { BillingSubscriptionRepository } from './repositories/billingSubscription.repository.js';
import { BillingUsageRepository } from './repositories/billingUsage.repository.js';
import { ConnectionRepository } from './repositories/connection.repository.js';
import { CryptoRepository } from './repositories/crypto.repository.js';
import { DatabaseRepository } from './repositories/database.repository.js';
import { DiscordRepository } from './repositories/discord.repository.js';
import { EmailSuppressionRepository } from './repositories/emailSuppression.repository.js';
import { InviteCodeRepository } from './repositories/inviteCode.repository.js';
import { OidcRepository } from './repositories/oidc.repository.js';
import { RepositoryRepository } from './repositories/repository.repository.js';
import { RepositoryMetricsRepository } from './repositories/repositoryMetrics.repository.js';
import { RepositoryMetricsHistoryRepository } from './repositories/repositoryMetricsHistory.repository.js';
import { SessionRepository } from './repositories/session.repository.js';
import { SettingsRepository } from './repositories/settings.repository.js';
import { StorageRepository } from './repositories/storage.repository.js';
import { SupportLogSessionRepository } from './repositories/supportLogSession.repository.js';
import { TicketRepository } from './repositories/ticket.repository.js';
import { TopologyRepository } from './repositories/topology.repository.js';
import { UserRepository } from './repositories/user.repository.js';
import { UserAllowlistRepository } from './repositories/userAllowlist.repository.js';
import { AuthService } from './services/auth.service.js';
import { BackupNotificationService } from './services/backupNotification.service.js';
import { BillingService } from './services/billing.service.js';
import { BillingCheckoutService } from './services/billingCheckout.service.js';
import { BillingSubscriptionService } from './services/billingSubscription.service.js';
import { BillingUsageService } from './services/billingUsage.service.js';
import { ConnectionService } from './services/connection.service.js';
import { DatabaseService } from './services/database.service.js';
import { DiscordService } from './services/discord.service.js';
import { EmailPreferencesService } from './services/emailPreferences.service.js';
import { FamilyService } from './services/family.service.js';
import { MetaService } from './services/meta.service.js';
import { MetricsService } from './services/metrics.service.js';
import { RepositoryService } from './services/repository.service.js';
import { SupportLogService } from './services/supportLog.service.js';
import { TopologyService } from './services/topology.service.js';
import { BillingUsageJobService } from './services/worker/billingUsageJob.service.js';
import { getKyselyConfig } from './utils/database.js';

export const imports = [KyselyModule.forRoot(getKyselyConfig()), ScheduleModule.forRoot()];

export const controllers = [
  AuthController,
  BillingController,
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
  EmailPreferencesController,
  ResendWebhookController,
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
        es256PrivateKey: env.JWT_PRIVATE_KEY,
        hybridPrivateKey: env.JWT_HYBRID_PRIVATE_KEY,
        expiresIn: env.JWT_EXPIRES_IN,
      }),
  },
  TopologyRepository,
  SettingsRepository,
  ConnectionRepository,
  DatabaseRepository,
  DiscordRepository,
  CryptoRepository,
  EmailSuppressionRepository,
  OidcRepository,
  TicketRepository,
  UserRepository,
  UserAllowlistRepository,
  InviteCodeRepository,
  RepositoryRepository,
  RepositoryMetricsRepository,
  RepositoryMetricsHistoryRepository,
  SessionRepository,
  SupportLogSessionRepository,
  BillingCustomerRepository,
  BillingSubscriptionRepository,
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
  FamilyService,
  DiscordService,
  SupportLogService,
  EmailPreferencesService,
  BillingService,
  BillingCheckoutService,
  BillingSubscriptionService,
  BillingUsageService,
  BillingUsageJobService,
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
export class AppModule {}
