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
import { AllowlistController } from './controllers/allowlist.controller.js';
import { AuthController } from './controllers/auth.controller.js';
import { ColumboController } from './controllers/columbo.controller.js';
import { DiscordInviteController } from './controllers/discordInvite.controller.js';
import { EmailController } from './controllers/email.controller.js';
import { FeaturesController } from './controllers/features.controller.js';
import { InviteCodeController } from './controllers/inviteCode.controller.js';
import { RepositoryController } from './controllers/repository.controller.js';
import { SessionController } from './controllers/session.controller.js';
import { SettingsController } from './controllers/settings.controller.js';
import { StatsController } from './controllers/stats.controller.js';
import { UserController } from './controllers/user.controller.js';
import { env } from './env.js';
import { AuthGuard } from './middleware/auth.guard.js';
import { BillingAccountRepository } from './repositories/billingAccount.repository.js';
import { ColumboRepository } from './repositories/columbo.repository.js';
import { ConnectionRepository } from './repositories/connection.repository.js';
import { DatabaseRepository } from './repositories/database.repository.js';
import { DiscordInviteRepository } from './repositories/discordInvite.repository.js';
import { DiscordLinkRepository } from './repositories/discordLink.repository.js';
import { EmailAudienceRepository } from './repositories/emailAudience.repository.js';
import { EmailCampaignRepository } from './repositories/emailCampaign.repository.js';
import { EmailSuppressionRepository } from './repositories/emailSuppression.repository.js';
import { FeatureFlagRepository } from './repositories/featureFlag.repository.js';
import { FutoBackupsBotRepository } from './repositories/futoBackupsBot.repository.js';
import { InviteCodeRepository } from './repositories/inviteCode.repository.js';
import { OidcRepository } from './repositories/oidc.repository.js';
import { RepositoryRepository } from './repositories/repository.repository.js';
import { ResticJwtRepository } from './repositories/resticJwt.repository.js';
import { SessionRepository } from './repositories/session.repository.js';
import { SettingsRepository } from './repositories/settings.repository.js';
import { StorageRepository } from './repositories/storage.repository.js';
import { SupportLogSessionRepository } from './repositories/supportLogSession.repository.js';
import { TopologyRepository } from './repositories/topology.repository.js';
import { UserRepository } from './repositories/user.repository.js';
import { UserAllowlistRepository } from './repositories/userAllowlist.repository.js';
import { AllowlistService } from './services/allowlist.service.js';
import { AuthService } from './services/auth.service.js';
import { ColumboService } from './services/columbo.service.js';
import { DatabaseService } from './services/database.service.js';
import { DiscordInviteService } from './services/discordInvite.service.js';
import { EmailService } from './services/email.service.js';
import { FeaturesService } from './services/features.service.js';
import { InviteCodeService } from './services/inviteCode.service.js';
import { RepositoryService } from './services/repository.service.js';
import { SessionService } from './services/session.service.js';
import { SettingsService } from './services/settings.service.js';
import { StatsService } from './services/stats.service.js';
import { TopologyService } from './services/topology.service.js';
import { UserService } from './services/user.service.js';
import { getKyselyConfig } from './utils/database.js';

export const imports = [KyselyModule.forRoot(getKyselyConfig())];

export const controllers = [
  AuthController,
  UserController,
  SessionController,
  RepositoryController,
  AllowlistController,
  ColumboController,
  DiscordInviteController,
  InviteCodeController,
  SettingsController,
  FeaturesController,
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
        es256PrivateKey: env.JWT_PRIVATE_KEY,
        hybridPrivateKey: env.JWT_HYBRID_PRIVATE_KEY,
        expiresIn: env.JWT_EXPIRES_IN,
      }),
  },
  {
    provide: ResticJwtRepository,
    useFactory: () =>
      new ResticJwtRepository({
        es256PrivateKey: env.RESTIC_JWT_PRIVATE_KEY,
        hybridPrivateKey: env.RESTIC_JWT_HYBRID_PRIVATE_KEY,
        expiresIn: env.RESTIC_JWT_EXPIRES_IN,
      }),
  },
  ColumboRepository,
  DatabaseRepository,
  DiscordInviteRepository,
  InviteCodeRepository,
  DiscordLinkRepository,
  BillingAccountRepository,
  EmailAudienceRepository,
  EmailCampaignRepository,
  EmailSuppressionRepository,
  FutoBackupsBotRepository,
  DatabaseService,
  OidcRepository,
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
  EmailService,
  StatsService,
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
