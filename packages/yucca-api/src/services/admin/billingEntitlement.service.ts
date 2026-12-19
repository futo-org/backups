import { renderStorageGrantEmail } from '@common/emails';
import { FeatureFlags, storageGrantMessage, StorageGrantTemplate } from '@common/server';
import { EmailRepository } from '@common/server/email';
import { LoggerRepository } from '@common/server/otel';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { once } from 'node:events';
import {
  BillingDomainEntitlementCreateDto,
  BillingEntitlementDto,
  BillingEntitlementListDto,
  UserBillingEntitlementCreatedDto,
  UserBillingEntitlementCreateDto,
  UserBillingEntitlementsDto,
} from 'src/dto/admin/billing.dto.js';
import { AuthDto } from 'src/dto/auth.dto.js';
import { env } from 'src/env.js';
import { BillingEntitlementRepository } from 'src/repositories/billingEntitlement.repository.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { FeaturesService } from 'src/services/admin/features.service.js';
import { BillingService } from 'src/services/billing.service.js';
import { EntitlementGrant } from 'src/utils/entitlement.js';

@Injectable()
export class BillingEntitlementService {
  constructor(
    private readonly billing: BillingService,
    private readonly features: FeaturesService,
    private readonly entitlements: BillingEntitlementRepository,
    private readonly users: UserRepository,
    private readonly email: EmailRepository,
    private readonly suppressions: EmailSuppressionRepository,
    private readonly logger: LoggerRepository,
  ) {}

  async getUserEntitlements(userId: string): Promise<UserBillingEntitlementsDto> {
    await this.getUser(userId);
    const payerId = await this.billing.getPayerId(userId);
    const [current, entitlements] = await Promise.all([
      this.billing.getEntitlement(payerId),
      this.entitlements.getForUser(userId),
    ]);

    return { familyOwnerId: payerId === userId ? undefined : payerId, current, entitlements };
  }

  async listEntitlements(): Promise<BillingEntitlementListDto> {
    return { entitlements: await this.entitlements.list() };
  }

  async addUserEntitlement(
    auth: AuthDto,
    userId: string,
    {
      endsAt,
      reason,
      freeGigabytes,
      requiresSubscription,
      keepMinimum,
      emailTemplate,
    }: UserBillingEntitlementCreateDto,
  ): Promise<UserBillingEntitlementCreatedDto> {
    const user = await this.getUser(userId);
    const entitlement = await this.entitlements.create({
      userId,
      freeGigabytes,
      requiresSubscription,
      keepMinimum,
      endsAt: this.toEndsAt(endsAt),
      reason,
      createdBy: auth.sub,
      createdAt: new Date(),
    });
    this.logger.info(`Entitlement ${entitlement.id} granted to user ${userId} by ${auth.sub}`);

    let emailStatus: UserBillingEntitlementCreatedDto['emailStatus'];
    if (emailTemplate) {
      const signal = AbortSignal.timeout(5000);
      try {
        const deadline = once(signal, 'abort').then(() => {
          throw signal.reason;
        });
        emailStatus = await Promise.race([this.notifyUser(user, entitlement, emailTemplate, signal), deadline]);
      } catch (error) {
        this.logger.error(error, `Failed to send storage grant email for entitlement ${entitlement.id}`);
        emailStatus = 'failed';
      }
      this.logger.info({ entitlementId: entitlement.id, emailTemplate, emailStatus }, 'Storage grant notification');
    }

    return { ...entitlement, email: user.email, emailStatus };
  }

  private async notifyUser(
    user: { id: string; email: string; disabled: boolean },
    entitlement: EntitlementGrant & { id: string },
    template: StorageGrantTemplate,
    signal: AbortSignal,
  ): Promise<'queued' | 'skipped'> {
    if (user.disabled || !this.email.isEnabled()) {
      return 'skipped';
    }
    const reasons = await this.suppressions.reasons(user.email);
    if (reasons.includes('bounced') || reasons.includes('complained')) {
      return 'skipped';
    }

    const [payerId, { features }] = await Promise.all([
      this.billing.getPayerId(user.id),
      this.features.getForUser(user.id),
    ]);
    const billingUrl = env.BILLING_RETURN_URL || new URL('/dashboard/billing', env.WEB_BASE_URL).href;
    const rendered = await renderStorageGrantEmail({
      ...storageGrantMessage(template, entitlement, payerId !== user.id),
      action: features[FeatureFlags.billing.key]
        ? { href: billingUrl, label: 'View billing' }
        : { href: new URL('/dashboard', env.WEB_BASE_URL).href, label: 'View dashboard' },
    });
    signal.throwIfAborted();
    await this.email.send(
      { to: user.email, tag: 'billing-storage-granted', ...rendered },
      { idempotencyKey: `storage-grant/${entitlement.id}`, signal },
    );
    return 'queued';
  }

  async addDomainEntitlement(
    auth: AuthDto,
    { domain, endsAt, reason, requiresSubscription, keepMinimum }: BillingDomainEntitlementCreateDto,
  ): Promise<BillingEntitlementDto> {
    const entitlement = await this.entitlements.create({
      domain,
      requiresSubscription,
      keepMinimum,
      endsAt: this.toEndsAt(endsAt),
      reason,
      createdBy: auth.sub,
      createdAt: new Date(),
    });
    this.logger.info(`Entitlement ${entitlement.id} granted to @${domain} by ${auth.sub}`);

    return { ...entitlement, email: null };
  }

  async revokeEntitlement(auth: AuthDto, id: string): Promise<BillingEntitlementDto> {
    const existing = await this.entitlements.get(id);

    if (!existing) {
      throw new NotFoundException('Entitlement not found');
    }

    const revoked = await this.entitlements.revoke(id, auth.sub);

    if (!revoked) {
      throw new ConflictException('This entitlement is already revoked');
    }

    this.logger.info(`Entitlement ${id} revoked by ${auth.sub}`);

    return { ...revoked, email: existing.email };
  }

  private toEndsAt(endsAt: Date | null) {
    if (endsAt !== null && endsAt <= new Date()) {
      throw new BadRequestException('Choose an end date in the future');
    }

    return endsAt;
  }

  private async getUser(userId: string) {
    const user = await this.users.getById(userId);

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user;
  }
}
