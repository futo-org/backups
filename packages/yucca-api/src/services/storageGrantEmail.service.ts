import { renderStorageGrantEmail } from '@common/emails';
import { FeatureFlags, resolveFeatures, storageGrantMessage, StorageGrantTemplate } from '@common/server';
import { EmailRepository } from '@common/server/email';
import { LoggerRepository } from '@common/server/otel';
import { Injectable } from '@nestjs/common';
import { once } from 'node:events';
import { env } from 'src/env.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { TestingGroupRepository } from 'src/repositories/testingGroup.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { BillingService } from 'src/services/billing.service.js';
import { EntitlementGrant } from 'src/utils/entitlement.js';

type Recipient = { id: string; email: string; disabled: boolean };
type Grant = Pick<EntitlementGrant, 'freeGigabytes' | 'requiresSubscription' | 'keepMinimum' | 'endsAt'> & {
  id: string;
  isCredit?: boolean;
};

@Injectable()
export class StorageGrantEmailService {
  constructor(
    private readonly billing: BillingService,
    private readonly users: UserRepository,
    private readonly groups: TestingGroupRepository,
    private readonly email: EmailRepository,
    private readonly suppressions: EmailSuppressionRepository,
    private readonly logger: LoggerRepository,
  ) {}

  async send(user: Recipient, entitlement: Grant, emailTemplate?: StorageGrantTemplate | null) {
    let emailStatus: 'queued' | 'skipped' | 'failed' | undefined;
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

    return emailStatus;
  }

  private async notifyUser(
    user: Recipient,
    entitlement: Grant,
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

    const [payerId, overrides, groups] = await Promise.all([
      this.billing.getPayerId(user.id),
      this.users.getFeatureOverrides(user.id),
      this.groups.listForUser(user.id),
    ]);
    const features = resolveFeatures(overrides, groups);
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
}
