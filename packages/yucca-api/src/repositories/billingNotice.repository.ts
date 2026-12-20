import { Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { BillingNoticeKind, BillingStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';

@Injectable()
export class BillingNoticeRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  getNotices(kinds: BillingNoticeKind[]) {
    return this.db
      .selectFrom('billingNotices')
      .select(['userId', 'kind', 'reference', 'createdAt'])
      .where('kind', 'in', kinds)
      .execute();
  }

  async record(userId: string, kind: BillingNoticeKind, reference: string, createdAt: Date) {
    await this.db
      .insertInto('billingNotices')
      .values({ userId, kind, reference, createdAt })
      .onConflict((oc) => oc.columns(['userId', 'kind', 'reference']).doNothing())
      .execute();
  }

  getPendingAuthorizationReceipts() {
    return this.db
      .selectFrom('billingPaymentAuthorizations as authorization')
      .innerJoin('billingSubscriptions as subscription', 'subscription.id', 'authorization.billingSubscriptionId')
      .innerJoin('billingCustomers as customer', 'customer.id', 'subscription.billingCustomerId')
      .innerJoin('users', 'users.id', 'customer.userId')
      .select([
        'users.id as userId',
        'users.email',
        'authorization.id',
        'authorization.disclosure',
        'authorization.authorizationText',
        'authorization.termsVersion',
        'authorization.acceptedAt',
      ])
      .where('users.disabled', '=', false)
      .whereRef('authorization.userId', '=', 'users.id')
      .where('authorization.completedAt', 'is not', null)
      .where('authorization.revokedAt', 'is', null)
      .where('subscription.status', '=', BillingStatus.Active)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('billingNotices')
              .select('id')
              .whereRef('billingNotices.userId', '=', 'users.id')
              .where('kind', '=', BillingNoticeKind.PaymentAuthorization)
              .whereRef('reference', '=', eb.cast<string>('authorization.id', 'text')),
          ),
        ),
      )
      .execute();
  }

  getSubscriptionsToNotify(endedSince: Date) {
    return this.db
      .selectFrom('billingSubscriptions')
      .innerJoin('billingCustomers', 'billingCustomers.id', 'billingSubscriptions.billingCustomerId')
      .innerJoin('users', 'users.id', 'billingCustomers.userId')
      .select([
        'billingSubscriptions.id',
        'billingSubscriptions.providerSubscriptionId',
        'billingSubscriptions.status',
        'billingSubscriptions.inactiveReason',
        'billingSubscriptions.cancelAt',
        'billingSubscriptions.endedAt',
        'billingSubscriptions.paymentFailedAt',
        'users.id as userId',
        'users.email',
      ])
      .select((eb) => [
        eb
          .exists(
            eb
              .selectFrom('billingStatusChanges')
              .select('billingStatusChanges.id')
              .whereRef('billingStatusChanges.billingSubscriptionId', '=', 'billingSubscriptions.id')
              .where('billingStatusChanges.toStatus', '=', BillingStatus.Active),
          )
          .as('wasActive'),
        eb
          .selectFrom('billingStatusChanges')
          .select((change) => change.fn.max<Date>('billingStatusChanges.changedAt').as('changedAt'))
          .whereRef('billingStatusChanges.billingSubscriptionId', '=', 'billingSubscriptions.id')
          .where('billingStatusChanges.toStatus', '=', BillingStatus.Inactive)
          .as('inactiveSince'),
      ])
      .where('users.disabled', '=', false)
      .where((eb) =>
        eb.or([eb('billingSubscriptions.endedAt', 'is', null), eb('billingSubscriptions.endedAt', '>=', endedSince)]),
      )
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('billingSubscriptions as newer')
              .select('newer.id')
              .whereRef('newer.billingCustomerId', '=', 'billingSubscriptions.billingCustomerId')
              .whereRef('newer.startedAt', '>', 'billingSubscriptions.startedAt'),
          ),
        ),
      )
      .execute();
  }
}
