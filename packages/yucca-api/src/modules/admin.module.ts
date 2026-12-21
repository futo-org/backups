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
import { KyselyModule } from 'nestjs-kysely';
import { ZodSerializerInterceptor, ZodValidationPipe } from 'nestjs-zod';
import { AllowlistController } from 'src/controllers/admin/allowlist.controller.js';
import { AnnouncementController } from 'src/controllers/admin/announcement.controller.js';
import { AuthController } from 'src/controllers/admin/auth.controller.js';
import { BillingController } from 'src/controllers/admin/billing.controller.js';
import { ColumboController } from 'src/controllers/admin/columbo.controller.js';
import { DiscordInviteController } from 'src/controllers/admin/discordInvite.controller.js';
import { EmailController } from 'src/controllers/admin/email.controller.js';
import { FeaturesController } from 'src/controllers/admin/features.controller.js';
import { InviteCodeController } from 'src/controllers/admin/inviteCode.controller.js';
import { RepositoryController } from 'src/controllers/admin/repository.controller.js';
import { SessionController } from 'src/controllers/admin/session.controller.js';
import { SettingsController } from 'src/controllers/admin/settings.controller.js';
import { StatsController } from 'src/controllers/admin/stats.controller.js';
import { StorageOfferController } from 'src/controllers/admin/storageOffer.controller.js';
import { TestingGroupController } from 'src/controllers/admin/testingGroup.controller.js';
import { UserController } from 'src/controllers/admin/user.controller.js';
import { adminEnv } from 'src/env.admin.js';
import { AuthGuard } from 'src/middleware/adminAuth.guard.js';
import { AdminOidcRepository } from 'src/repositories/adminOidc.repository.js';
import { AnnouncementRepository } from 'src/repositories/announcement.repository.js';
import { BillingRepository } from 'src/repositories/billing.repository.js';
import { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import { BillingCustomerRepository } from 'src/repositories/billingCustomer.repository.js';
import { BillingDashboardRepository } from 'src/repositories/billingDashboard.repository.js';
import { BillingEntitlementRepository } from 'src/repositories/billingEntitlement.repository.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { BillingProviderStripeRepository } from 'src/repositories/billingProviderStripe.repository.js';
import { BillingSubscriptionRepository } from 'src/repositories/billingSubscription.repository.js';
import { BillingUsageRepository } from 'src/repositories/billingUsage.repository.js';
import { ClerkRepository } from 'src/repositories/clerk.repository.js';
import { ColumboRepository } from 'src/repositories/columbo.repository.js';
import { ConnectionRepository } from 'src/repositories/connection.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { DiscordInviteRepository } from 'src/repositories/discordInvite.repository.js';
import { DiscordLinkRepository } from 'src/repositories/discordLink.repository.js';
import { EmailAudienceRepository } from 'src/repositories/emailAudience.repository.js';
import { EmailCampaignRepository } from 'src/repositories/emailCampaign.repository.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { FeatureFlagRepository } from 'src/repositories/featureFlag.repository.js';
import { FutoBackupsBotRepository } from 'src/repositories/futoBackupsBot.repository.js';
import { InviteCodeRepository } from 'src/repositories/inviteCode.repository.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { ResticJwtRepository } from 'src/repositories/resticJwt.repository.js';
import { SessionRepository } from 'src/repositories/session.repository.js';
import { SettingsRepository } from 'src/repositories/settings.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { StorageCreditRepository } from 'src/repositories/storageCredit.repository.js';
import { StorageOfferRepository } from 'src/repositories/storageOffer.repository.js';
import { SupportLogSessionRepository } from 'src/repositories/supportLogSession.repository.js';
import { TestingGroupRepository } from 'src/repositories/testingGroup.repository.js';
import { TopologyRepository } from 'src/repositories/topology.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { UserAllowlistRepository } from 'src/repositories/userAllowlist.repository.js';
import { AllowlistService } from 'src/services/admin/allowlist.service.js';
import { AnnouncementService } from 'src/services/admin/announcement.service.js';
import { AuthService } from 'src/services/admin/auth.service.js';
import { BillingAdminService } from 'src/services/admin/billingAdmin.service.js';
import { BillingDashboardService } from 'src/services/admin/billingDashboard.service.js';
import { BillingEntitlementService } from 'src/services/admin/billingEntitlement.service.js';
import { ColumboService } from 'src/services/admin/columbo.service.js';
import { DiscordInviteService } from 'src/services/admin/discordInvite.service.js';
import { FeaturesService } from 'src/services/admin/features.service.js';
import { InviteCodeService } from 'src/services/admin/inviteCode.service.js';
import { RepositoryService } from 'src/services/admin/repository.service.js';
import { SessionService } from 'src/services/admin/session.service.js';
import { SettingsService } from 'src/services/admin/settings.service.js';
import { StatsService } from 'src/services/admin/stats.service.js';
import { TestingGroupService } from 'src/services/admin/testingGroup.service.js';
import { UserService } from 'src/services/admin/user.service.js';
import { BillingService } from 'src/services/billing.service.js';
import { BillingSubscriptionService } from 'src/services/billingSubscription.service.js';
import { DatabaseService } from 'src/services/database.service.js';
import { EmailService } from 'src/services/email.service.js';
import { StorageGrantEmailService } from 'src/services/storageGrantEmail.service.js';
import { StorageOfferService } from 'src/services/storageOffer.service.js';
import { TopologyService } from 'src/services/topology.service.js';
import { getKyselyConfig } from 'src/utils/database.js';

export const imports = [KyselyModule.forRoot(getKyselyConfig())];

export const controllers = [
  AuthController,
  BillingController,
  StorageOfferController,
  UserController,
  SessionController,
  RepositoryController,
  AllowlistController,
  ColumboController,
  DiscordInviteController,
  InviteCodeController,
  SettingsController,
  FeaturesController,
  TestingGroupController,
  AnnouncementController,
  EmailController,
  StatsController,
];

export const providers: Provider[] = [
  WideContextRepository,
  LoggerRepository,
  EmailRepository,
  {
    provide: JwtRepository,
    useFactory: () =>
      new JwtRepository({
        es256PrivateKey: adminEnv.JWT_PRIVATE_KEY,
        hybridPrivateKey: adminEnv.JWT_HYBRID_PRIVATE_KEY,
        expiresIn: adminEnv.JWT_EXPIRES_IN,
      }),
  },
  {
    provide: ResticJwtRepository,
    useFactory: () =>
      new ResticJwtRepository({
        es256PrivateKey: adminEnv.RESTIC_JWT_PRIVATE_KEY,
        hybridPrivateKey: adminEnv.RESTIC_JWT_HYBRID_PRIVATE_KEY,
        expiresIn: adminEnv.RESTIC_JWT_EXPIRES_IN,
      }),
  },
  {
    provide: ClerkRepository,
    useFactory: () => new ClerkRepository(adminEnv.CLERK_SECRET_KEY),
  },
  ColumboRepository,
  DatabaseRepository,
  DiscordInviteRepository,
  InviteCodeRepository,
  DiscordLinkRepository,
  BillingRepository,
  BillingAccountRepository,
  BillingCustomerRepository,
  BillingDashboardRepository,
  BillingEntitlementRepository,
  StorageOfferRepository,
  StorageGrantEmailService,
  StorageOfferService,
  BillingSubscriptionRepository,
  StorageCreditRepository,
  BillingUsageRepository,
  { provide: BillingProviderRepository, useClass: BillingProviderStripeRepository },
  EmailAudienceRepository,
  EmailCampaignRepository,
  EmailSuppressionRepository,
  FutoBackupsBotRepository,
  DatabaseService,
  AdminOidcRepository,
  UserRepository,
  UserAllowlistRepository,
  SessionRepository,
  SupportLogSessionRepository,
  RepositoryRepository,
  SettingsRepository,
  StorageRepository,
  TopologyRepository,
  ConnectionRepository,
  FeatureFlagRepository,
  TestingGroupRepository,
  AnnouncementRepository,
  AllowlistService,
  ColumboService,
  DiscordInviteService,
  InviteCodeService,
  AuthService,
  UserService,
  SessionService,
  SettingsService,
  TopologyService,
  RepositoryService,
  FeaturesService,
  TestingGroupService,
  AnnouncementService,
  EmailService,
  StatsService,
  BillingService,
  BillingSubscriptionService,
  BillingAdminService,
  BillingEntitlementService,
  BillingDashboardService,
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
export class AdminModule {}
