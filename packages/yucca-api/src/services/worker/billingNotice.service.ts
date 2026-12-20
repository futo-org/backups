import {
  renderBillingAuthorizationEmail,
  renderBillingCancelledEmail,
  renderBillingEnabledEmail,
  renderBillingPaymentEmail,
  renderBillingReminderEmail,
  type RenderedEmail,
} from '@common/emails';
import { FeatureFlags, MS_PER_DAY, stagesGranting } from '@common/server';
import { EmailRepository } from '@common/server/email';
import { LoggerRepository } from '@common/server/otel';
import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  BILLING_DELETION_DAYS,
  BILLING_GRACE_PERIOD_DAYS,
  BILLING_NOTICE_LOOKBACK_DAYS,
  BILLING_RETENTION_DAYS,
} from 'src/constants.js';
import { DatabaseLock } from 'src/enum.js';
import { env } from 'src/env.js';
import { BillingAccountRepository } from 'src/repositories/billingAccount.repository.js';
import { BillingNoticeRepository } from 'src/repositories/billingNotice.repository.js';
import { BillingProviderRepository, ProviderCurrentPrice } from 'src/repositories/billingProvider.repository.js';
import { BillingSubscriptionRepository } from 'src/repositories/billingSubscription.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { EmailAudienceRepository } from 'src/repositories/emailAudience.repository.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { BillingInactiveReason, BillingNoticeKind, BillingStatus } from 'src/schema/enum.js';
import { BillingService } from 'src/services/billing.service.js';
import { dueBillingReminder, estimateMonthlyCost, hasActiveSubscription } from 'src/utils/billing.js';
import { formatEmailBytes, formatEmailCard, formatEmailMoney, formatEmailTimestamp } from 'src/utils/email.js';
import { chargeableBytes, Entitlement, isCovered, waivesMinimum } from 'src/utils/entitlement.js';
import { formatUtcDay, toUtcDay } from 'src/utils/usageMath.js';

type Recipient = { userId: string; email: string };

type Notice = { kind: BillingNoticeKind; reference: string; render: () => Promise<RenderedEmail> };

type SubscriptionToNotify = Awaited<ReturnType<BillingNoticeRepository['getSubscriptionsToNotify']>>[number];

const PAYER_NOTICES = [BillingNoticeKind.Enabled, BillingNoticeKind.Reminder, BillingNoticeKind.AllowanceExceeded];

const SUBSCRIPTION_NOTICES = [
  BillingNoticeKind.PaymentFailed,
  BillingNoticeKind.PaymentPaused,
  BillingNoticeKind.CancellationScheduled,
  BillingNoticeKind.CancellationEnded,
];

const noticeKey = (userId: string, kind: BillingNoticeKind, reference: string) => `${userId}/${kind}/${reference}`;

const webUrl = (path: string) => new URL(path, env.WEB_BASE_URL).href;

const billingUrl = () => env.BILLING_RETURN_URL || webUrl('/dashboard/billing');

const daysAfter = (at: Date, days: number) => new Date(at.getTime() + days * MS_PER_DAY);

const retentionFrom = (unpaidFrom: Date) => ({
  keptUntil: formatUtcDay(daysAfter(unpaidFrom, BILLING_RETENTION_DAYS)),
  deletedBy: formatUtcDay(daysAfter(unpaidFrom, BILLING_DELETION_DAYS)),
});

const accessEndsAfter = (endsAt: Date) =>
  env.BILLING_STARTS_AT && (env.BILLING_STARTS_AT > endsAt ? env.BILLING_STARTS_AT : endsAt);

@Injectable()
export class BillingNoticeService {
  constructor(
    private readonly notices: BillingNoticeRepository,
    private readonly audience: EmailAudienceRepository,
    private readonly billingAccounts: BillingAccountRepository,
    private readonly billing: BillingService,
    private readonly subscriptions: BillingSubscriptionRepository,
    private readonly provider: BillingProviderRepository,
    private readonly suppressions: EmailSuppressionRepository,
    private readonly database: DatabaseRepository,
    private readonly email: EmailRepository,
    private readonly logger: LoggerRepository,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async sendNotices() {
    if (!this.provider.isEnabled() || !this.email.isEnabled()) {
      return;
    }

    await this.database.tryWithLock(DatabaseLock.BillingNotices, () => this.notify(new Date()));
  }

  async notify(now: Date) {
    for (const receipt of await this.notices.getPendingAuthorizationReceipts()) {
      try {
        await this.send(now, receipt, {
          kind: BillingNoticeKind.PaymentAuthorization,
          reference: receipt.id,
          render: () =>
            renderBillingAuthorizationEmail({
              acceptedAt: formatEmailTimestamp(receipt.acceptedAt),
              termsVersion: receipt.termsVersion,
              disclosure: receipt.disclosure,
              authorizationText: receipt.authorizationText,
              billingUrl: billingUrl(),
            }),
        });
      } catch (error) {
        this.logger.error(error, 'Could not send payment authorization receipt');
      }
    }
    await this.notifyPayers(now);
    await this.notifySubscribers(now);
  }

  private async notifyPayers(now: Date) {
    const startsAt = env.BILLING_STARTS_AT;

    if (!startsAt) {
      return;
    }

    const flag = FeatureFlags.billing;
    const users = await this.audience.usersWithFlag(flag.key, flag.default, stagesGranting(flag.stage), false);
    const familyMembers = await this.billingAccounts.getFamilyMemberIds();
    const sent = await this.notices.getNotices(PAYER_NOTICES);
    let price: Promise<ProviderCurrentPrice> | undefined;
    const currentPrice = () => (price ??= this.provider.getCurrentPrice());

    const grants = await this.billing.getCurrentEntitlements(
      users.flatMap(({ userId }) => (userId ? [userId] : [])),
      now,
    );

    for (const { userId, email } of users) {
      if (!userId || familyMembers.has(userId)) {
        continue;
      }

      const allowances = grants.get(userId);
      if (isCovered(allowances?.withoutSubscription)) {
        continue;
      }

      const notices = sent.filter((notice) => notice.userId === userId);

      try {
        const grant = allowances?.subscriberOnly ?? allowances?.withoutSubscription;
        const exceeded = allowances?.withoutSubscription?.overQuota ? allowances.withoutSubscription : undefined;
        await this.notifyPayer({ userId, email }, notices, startsAt, now, currentPrice, grant ?? undefined, exceeded);
      } catch (error) {
        this.logger.error(error, `Failed to send a billing notice to user ${userId}`);
      }
    }
  }

  private async notifyPayer(
    recipient: Recipient,
    notices: Awaited<ReturnType<BillingNoticeRepository['getNotices']>>,
    startsAt: Date,
    now: Date,
    currentPrice: () => Promise<ProviderCurrentPrice>,
    grant?: Entitlement,
    exceeded?: Entitlement,
  ) {
    const enabled = notices.find(({ kind }) => kind === BillingNoticeKind.Enabled);
    const subscription = await this.subscriptions.getLatestSubscriptionByUser(recipient.userId);
    const subscribed = hasActiveSubscription(subscription);
    const common = {
      startsAt: formatUtcDay(startsAt),
      retention: retentionFrom(startsAt > now ? startsAt : now),
      billingUrl: billingUrl(),
      backupsUrl: webUrl('/dashboard/backups'),
    };

    if (startsAt <= now && exceeded && !subscribed && !subscription?.paymentFailedAt) {
      const kind = BillingNoticeKind.AllowanceExceeded;
      const reference = `${exceeded.freeGigabytes}:${exceeded.endsAt?.toISOString() ?? 'permanent'}`;
      if (notices.some((notice) => notice.kind === kind && notice.reference === reference)) {
        return;
      }
      const usage = await this.getUsage(recipient.userId, currentPrice, grant);
      if (usage.backups > 0) {
        await this.send(now, recipient, {
          kind,
          reference,
          render: () =>
            renderBillingEnabledEmail({ ...common, started: true, usage, exceededGigabytes: exceeded.freeGigabytes }),
        });
      }
      return;
    }

    if (!enabled) {
      if (subscribed) {
        await this.notices.record(recipient.userId, BillingNoticeKind.Enabled, FeatureFlags.billing.key, now);
        return;
      }

      const usage = await this.getUsage(recipient.userId, currentPrice, grant);
      await this.send(now, recipient, {
        kind: BillingNoticeKind.Enabled,
        reference: FeatureFlags.billing.key,
        render: () =>
          renderBillingEnabledEmail({ ...common, started: startsAt <= now, usage: usage.backups > 0 ? usage : null }),
      });
      return;
    }

    const reminderWindow = subscribed ? undefined : dueBillingReminder(startsAt, enabled.createdAt, now);
    const reference = `${toUtcDay(startsAt)}:${reminderWindow}`;

    if (
      reminderWindow === undefined ||
      notices.some((notice) => notice.kind === BillingNoticeKind.Reminder && notice.reference === reference)
    ) {
      return;
    }

    const usage = await this.getUsage(recipient.userId, currentPrice, grant);

    if (usage.storedBytes === 0) {
      return;
    }

    await this.send(now, recipient, {
      kind: BillingNoticeKind.Reminder,
      reference,
      render: () =>
        renderBillingReminderEmail({
          ...common,
          daysLeft: Math.floor((startsAt.getTime() - now.getTime()) / MS_PER_DAY),
          usage,
        }),
    });
  }

  private async notifySubscribers(now: Date) {
    const subscriptions = await this.notices.getSubscriptionsToNotify(daysAfter(now, -BILLING_NOTICE_LOOKBACK_DAYS));
    const notices = await this.notices.getNotices(SUBSCRIPTION_NOTICES);
    const sent = new Set(notices.map(({ userId, kind, reference }) => noticeKey(userId, kind, reference)));

    const grants = await this.billing.getCurrentEntitlements(
      subscriptions.map(({ userId }) => userId),
      now,
    );

    for (const subscription of subscriptions) {
      const allowances = grants.get(subscription.userId);
      if (isCovered(allowances?.withoutSubscription)) {
        continue;
      }

      for (const notice of this.subscriptionNotices(subscription, now)) {
        if (sent.has(noticeKey(subscription.userId, notice.kind, notice.reference))) {
          continue;
        }

        try {
          await this.send(now, subscription, notice);
        } catch (error) {
          this.logger.error(error, `Failed to send a billing notice for subscription ${subscription.id}`);
        }
      }
    }
  }

  private subscriptionNotices(subscription: SubscriptionToNotify, now: Date): Notice[] {
    const {
      id,
      providerSubscriptionId,
      status,
      inactiveReason,
      cancelAt,
      endedAt,
      paymentFailedAt,
      inactiveSince,
      wasActive,
      userId,
    } = subscription;
    const common = { billingUrl: billingUrl() };
    const cancellation = (stage: 'scheduled' | 'ended', endsAt: Date) => async () => {
      const accessEndsAt = accessEndsAfter(endsAt);
      const [backups, billableBytes] = await Promise.all([
        this.billingAccounts.countBackups(userId),
        this.billingAccounts.sumBillableBytes(userId),
      ]);

      return renderBillingCancelledEmail({
        ...common,
        stage,
        endsAt: formatUtcDay(endsAt),
        accessEndsAt: accessEndsAt && formatUtcDay(accessEndsAt),
        retention: accessEndsAt && retentionFrom(accessEndsAt),
        stopped: accessEndsAt !== null && accessEndsAt <= now,
        backups,
        billableData: formatEmailBytes(billableBytes),
      });
    };

    if (endedAt) {
      return inactiveReason === BillingInactiveReason.Cancelled && wasActive
        ? [{ kind: BillingNoticeKind.CancellationEnded, reference: id, render: cancellation('ended', endedAt) }]
        : [];
    }

    const notices: Notice[] = [];

    if (status === BillingStatus.Active && paymentFailedAt) {
      notices.push({
        kind: BillingNoticeKind.PaymentFailed,
        reference: `${id}:${paymentFailedAt.toISOString()}`,
        render: async () =>
          renderBillingPaymentEmail({
            ...common,
            stage: 'failed',
            pausesOn: formatUtcDay(daysAfter(paymentFailedAt, BILLING_GRACE_PERIOD_DAYS)),
            retention: retentionFrom(daysAfter(paymentFailedAt, BILLING_GRACE_PERIOD_DAYS)),
            payment: await this.getPaymentDetails(providerSubscriptionId),
          }),
      });
    }

    if (
      status === BillingStatus.Inactive &&
      inactiveReason === BillingInactiveReason.PaymentFailed &&
      inactiveSince &&
      inactiveSince >= daysAfter(now, -BILLING_NOTICE_LOOKBACK_DAYS)
    ) {
      notices.push({
        kind: BillingNoticeKind.PaymentPaused,
        reference: `${id}:${inactiveSince.toISOString()}`,
        render: async () =>
          renderBillingPaymentEmail({
            ...common,
            stage: 'paused',
            pausesOn: formatUtcDay(inactiveSince),
            retention: retentionFrom(inactiveSince),
            payment: await this.getPaymentDetails(providerSubscriptionId),
          }),
      });
    }

    if (status === BillingStatus.Active && cancelAt && cancelAt > now) {
      notices.push({
        kind: BillingNoticeKind.CancellationScheduled,
        reference: `${id}:${cancelAt.toISOString()}`,
        render: cancellation('scheduled', cancelAt),
      });
    }

    return notices;
  }

  private async getPaymentDetails(providerSubscriptionId: string) {
    let failure;

    try {
      failure = await this.provider.getPaymentFailure(providerSubscriptionId);
    } catch (error) {
      this.logger.error(error, `Sending the payment email for ${providerSubscriptionId} without its payment details`);
      return null;
    }

    return failure
      ? {
          amountDue: formatEmailMoney(failure.amountDue, failure.currency),
          card: failure.card && formatEmailCard(failure.card),
          reason: failure.reason,
          paymentUrl: failure.paymentUrl,
          needsAuthentication: failure.needsAuthentication,
        }
      : null;
  }

  private async getUsage(ownerId: string, currentPrice: () => Promise<ProviderCurrentPrice>, grant?: Entitlement) {
    const [storedBytes, billableBytes, backups] = await Promise.all([
      this.billingAccounts.sumStoredBytes(ownerId),
      this.billingAccounts.sumBillableBytes(ownerId),
      this.billingAccounts.countBackups(ownerId),
    ]);
    const { perTerabyteMonth, currency } = await currentPrice();
    const excess = chargeableBytes(billableBytes, grant);

    return {
      storedBytes,
      storedData: formatEmailBytes(storedBytes),
      backups,
      monthlyCost: formatEmailMoney(
        waivesMinimum(billableBytes, grant) ? 0 : estimateMonthlyCost(excess, perTerabyteMonth),
        currency,
      ),
    };
  }

  private async send(now: Date, { userId, email }: Recipient, { kind, reference, render }: Notice) {
    const suppressed = await this.suppressions.reasons(email);

    if (suppressed.includes('bounced') || suppressed.includes('complained')) {
      return;
    }

    const rendered = await render();
    await this.email.send(
      { to: email, tag: `billing-${kind.replaceAll('_', '-')}`, ...rendered },
      { idempotencyKey: `billing-notice/${noticeKey(userId, kind, reference)}` },
    );
    await this.notices.record(userId, kind, reference, now);
  }
}
