import { EmailRepository } from '@common/server/email';
import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Insertable, Kysely } from 'kysely';
import { env } from 'src/env.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { BillingInactiveReason, BillingProviderName, BillingRoute, BillingStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { BillingSubscriptionTable } from 'src/schema/tables/billingSubscription.table.js';
import { BetaInvitesService } from 'src/services/worker/betaInvites.service.js';
import { BillingNoticeService } from 'src/services/worker/billingNotice.service.js';
import { InviteMetricsService } from 'src/services/worker/inviteMetrics.service.js';
import { MetricsService } from 'src/services/worker/metrics.service.js';
import { getKyselyConfig } from 'src/utils/database.js';
import { imports, providers } from '../src/modules/worker.module.js';
import { FakeBillingProvider } from './fakeBillingProvider.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

const DAY = 86_400_000;
const TB = 1_000_000_000_000;

const createPayer = async ({ name = 'foo', storedBytes = 2 * TB, billing = true } = {}) => {
  const { user, connection } = await testUtils.createUser(name, `${name}@example.com`, name);
  await testUtils.setFeatureOverride(user.id, 'billing', billing);

  if (storedBytes > 0) {
    await testUtils.createRepository(user.id, `${name} photos`);
    await testUtils.setConnectionBillableBytes(connection.id, storedBytes);
  }

  return user;
};

describe('Billing notices (e2e)', () => {
  let app: INestApplication;
  let db: Kysely<DB>;
  const provider = new FakeBillingProvider();
  const email = { isEnabled: jest.fn(() => true), send: jest.fn(), sendBatch: jest.fn() };
  const startsAt = new Date('2027-02-01T00:00:00Z');
  const before = (days: number) => new Date(startsAt.getTime() - days * DAY);

  const notify = (now: Date) => app.get(BillingNoticeService).notify(now);

  const sent = () =>
    email.send.mock.calls.map(([message]) => {
      const sentMessage = message as { to: string; subject: string; tag: string; textBody: string };

      return { ...sentMessage, textBody: sentMessage.textBody.replaceAll(/\s+/g, ' ') };
    });

  const subjects = () => sent().map(({ subject }) => subject);

  const subscribe = async (
    userId: string,
    subscription: Partial<Insertable<BillingSubscriptionTable>> = {},
    statusChanges: { toStatus: BillingStatus; changedAt: Date }[] = [
      { toStatus: BillingStatus.Active, changedAt: before(60) },
    ],
  ) => {
    const customer = await db
      .insertInto('billingCustomers')
      .values({ userId, provider: BillingProviderName.Fake, providerCustomerId: `cus_${userId}` })
      .returning('id')
      .executeTakeFirstOrThrow();
    const { id } = await db
      .insertInto('billingSubscriptions')
      .values({
        billingCustomerId: customer.id,
        provider: BillingProviderName.Fake,
        providerSubscriptionId: `sub_${userId}`,
        providerPriceId: 'price_1',
        route: BillingRoute.ProviderMerchant,
        status: BillingStatus.Active,
        currency: 'usd',
        startedAt: before(60),
        currentPeriodStart: before(10),
        currentPeriodEnd: before(-20),
        syncedAt: new Date(),
        ...subscription,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    for (const { toStatus, changedAt } of statusChanges) {
      await db
        .insertInto('billingStatusChanges')
        .values({ billingSubscriptionId: id, fromStatus: null, toStatus, reason: 'test', changedAt })
        .execute();
    }

    return id;
  };

  beforeAll(async () => {
    db = new Kysely(getKyselyConfig());
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      providers: [MetricService, ...providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .overrideProvider(BillingProviderRepository)
      .useValue(provider)
      .overrideProvider(MetricsService)
      .useValue({})
      .overrideProvider(BetaInvitesService)
      .useValue({})
      .overrideProvider(InviteMetricsService)
      .useValue({})
      .overrideProvider(EmailRepository)
      .useValue(email)
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    await testUtils.resetDatabase();
    Object.assign(provider, new FakeBillingProvider());
    provider.currentPrice = { perTerabyteMonth: '650', currency: 'usd' };
    env.BILLING_STARTS_AT = startsAt;
    env.BILLING_MINIMUM_MEGABYTE_MONTHS = 0;
    env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = null;
  });

  afterAll(() => {
    env.BILLING_STARTS_AT = null;
  });

  it('sends one copy of the exact checkout disclosure to the payer after completion', async () => {
    const user = await createPayer();
    const subscriptionId = await subscribe(user.id);
    const customer = await db
      .selectFrom('billingCustomers')
      .select('id')
      .where('userId', '=', user.id)
      .executeTakeFirstOrThrow();
    const { id } = await db
      .insertInto('billingCheckouts')
      .values({
        provider: BillingProviderName.Fake,
        providerCheckoutId: 'cs_receipt',
        billingCustomerId: customer.id,
        route: BillingRoute.ProviderMerchant,
        expiresAt: before(1),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('billingPaymentAuthorizations')
      .values({
        billingCheckoutId: id,
        userId: user.id,
        selectedCountry: 'GB',
        acceptedAt: before(32),
        termsVersion: 'review-1',
        authorizationVersion: 'abc',
        authorizationText: 'My exact authorization.',
        disclosure: 'My original pricing.',
      })
      .execute();
    await notify(before(31));
    expect(sent()).toHaveLength(0);
    await db
      .updateTable('billingPaymentAuthorizations')
      .set({ billingSubscriptionId: subscriptionId, completedAt: before(30) })
      .where('billingCheckoutId', '=', id)
      .execute();
    await notify(before(29));
    await notify(before(28));
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ to: user.email, tag: 'billing-payment-authorization' });
    expect(sent()[0].textBody).toContain('My exact authorization.');
    expect(sent()[0].textBody).toContain('My original pricing.');
  });

  describe('when billing is turned on', () => {
    it('emails the payer once with when billing starts, their usage and what it would cost', async () => {
      await createPayer();

      await notify(before(30));
      await notify(before(29));

      expect(sent()).toEqual([
        expect.objectContaining({
          to: 'foo@example.com',
          tag: 'billing-enabled',
          subject: 'FUTO Backups billing starts on 1 February 2027',
        }),
      ]);
      expect(sent()[0].textBody).toContain('2 TB in 1 backup');
      expect(sent()[0].textBody).toContain('$13.00');
      expect(sent()[0].textBody).toContain('Delete the backups you');
      expect(sent()[0].textBody).toContain('kept until at least 3 March 2027');
      expect(sent()[0].textBody).toContain('deleted by 2 May 2027 at the latest');
    });

    it('says billing has already started when the flag is turned on after the start date', async () => {
      await createPayer();

      await notify(before(-2));

      expect(subjects()).toEqual(['Action needed: your backups have stopped and your data is at risk']);
      expect(sent()[0].textBody).toContain('Your backup (2 TB) is at risk');
    });

    it('leaves out usage for payers without backups', async () => {
      await createPayer({ storedBytes: 0 });

      await notify(before(30));

      expect(sent()[0].textBody).not.toContain('At your current usage');
    });

    it('skips users without the billing flag, family members and disabled accounts', async () => {
      await createPayer({ name: 'flagless', billing: false });
      const owner = await createPayer({ name: 'owner' });
      const member = await createPayer({ name: 'member' });
      await testUtils.joinFamily(member.id, owner.id);
      const disabled = await createPayer({ name: 'disabled' });
      await testUtils.disableUser(disabled.id);

      await notify(before(30));

      expect(sent().map(({ to }) => to)).toEqual(['owner@example.com']);
    });

    it.each([
      [false, '$0.00'],
      [true, '$3.00'],
    ] as const)('estimates the unlocked storage with keepMinimum=%s at %s', async (keepMinimum, expected) => {
      const payer = await createPayer();
      env.BILLING_MINIMUM_MEGABYTE_MONTHS = 125_952;
      env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = 300;
      await db
        .insertInto('billingEntitlements')
        .values({
          userId: payer.id,
          requiresSubscription: true,
          freeGigabytes: 2000,
          keepMinimum,
          createdAt: before(60),
          reason: 'Contributor',
          createdBy: 'admin',
        })
        .execute();

      await notify(before(30));

      expect(sent()).toHaveLength(1);
      expect(sent()[0].textBody).toContain(expected);
    });

    it.each([true, false])(
      'warns once when an unsubscribed payer exceeds their allowance (previous notice: %s)',
      async (previousNotice) => {
        const user = await createPayer();
        if (previousNotice) {
          await notify(before(30));
          email.send.mockClear();
        }
        await db
          .insertInto('billingEntitlements')
          .values({
            userId: user.id,
            freeGigabytes: 2000,
            createdAt: before(10),
            reason: 'Support',
            createdBy: 'admin',
          })
          .execute();
        await notify(before(-1));
        expect(sent()).toHaveLength(0);
        await db
          .updateTable('connectionMetrics')
          .set({ billableBytes: 2 * TB + 1 })
          .execute();
        await notify(before(-2));
        await notify(before(-3));
        expect(sent()).toHaveLength(1);
        expect(sent()[0].tag).toBe('billing-allowance-exceeded');
        expect(sent()[0].textBody).toContain('2000 GB');
        expect(sent()[0].textBody).toContain('deleting entire backups');
      },
    );

    it('skips covered payers and estimates only the excess for others', async () => {
      const covered = await createPayer({ name: 'covered', storedBytes: TB });
      const above = await createPayer({ name: 'above' });
      await db
        .insertInto('billingEntitlements')
        .values(
          [covered, above].map(({ id }) => ({
            userId: id,
            freeGigabytes: 1000,
            createdAt: before(60),
            reason: 'Contributor',
            createdBy: 'admin',
          })),
        )
        .execute();

      await notify(before(30));

      expect(sent().map(({ to }) => to)).toEqual(['above@example.com']);
      expect(sent()[0].textBody).toContain('$6.50');
    });

    it('does not email payers with free storage until it ends', async () => {
      const user = await createPayer();
      await db
        .insertInto('billingEntitlements')
        .values({
          userId: user.id,
          reason: 'test',
          createdBy: 'test-admin',
          createdAt: before(60),
          endsAt: before(20),
        })
        .execute();

      await notify(before(30));
      await notify(before(19));

      expect(subjects()).toEqual(['FUTO Backups billing starts on 1 February 2027']);
    });

    it('does not email payers who already subscribed', async () => {
      const user = await createPayer();
      await subscribe(user.id);

      await notify(before(30));

      expect(sent()).toEqual([]);
    });

    it('waits for the price before emailing', async () => {
      await createPayer();
      provider.failCurrentPrice = true;

      await notify(before(30));
      expect(sent()).toEqual([]);
      provider.failCurrentPrice = false;
      await notify(before(30));

      expect(subjects()).toEqual(['FUTO Backups billing starts on 1 February 2027']);
    });
  });

  describe('as billing gets closer', () => {
    it('reminds payers without a subscription 14, 7, 3 and 1 days before billing starts', async () => {
      await createPayer();

      for (const daysLeft of [30, 20, 14, 13, 8, 7, 6, 3, 2, 1, 0.5, -1]) {
        await notify(before(daysLeft));
      }

      expect(subjects()).toEqual([
        'FUTO Backups billing starts on 1 February 2027',
        'Action needed: your backups stop in 14 days',
        'Action needed: your backups stop in 7 days',
        'Action needed: your backups stop in 3 days',
        'Action needed: your backups stop on 1 February 2027 at 00:00 UTC',
      ]);
      expect(sent()[1]).toMatchObject({ tag: 'billing-reminder' });
      expect(sent()[1].textBody).toContain('$13.00');
      expect(sent()[1].textBody).toContain('Your backup (2 TB) is at risk');
    });

    it('starts with the next reminder after a late billing email', async () => {
      await createPayer();

      await notify(before(5));
      await notify(before(4));
      await notify(before(3));

      expect(subjects()).toEqual([
        'FUTO Backups billing starts on 1 February 2027',
        'Action needed: your backups stop in 3 days',
      ]);
    });

    it('sends only the most urgent reminder after a missed run, with the days actually left', async () => {
      await createPayer();

      await notify(before(30));
      await notify(before(2));

      expect(subjects()).toEqual([
        'FUTO Backups billing starts on 1 February 2027',
        'Action needed: your backups stop in 2 days',
      ]);
    });

    it('counts the days actually left when a reminder goes out late', async () => {
      await createPayer();

      await notify(before(30));
      await notify(before(10));
      await notify(before(1.5));

      expect(subjects()).toEqual([
        'FUTO Backups billing starts on 1 February 2027',
        'Action needed: your backups stop in 10 days',
        'Action needed: your backups stop on 1 February 2027 at 00:00 UTC',
      ]);
    });

    it('does not remind subscribers or payers without stored data', async () => {
      await createPayer({ name: 'empty', storedBytes: 0 });
      const subscriber = await createPayer({ name: 'subscriber' });

      await notify(before(30));
      await subscribe(subscriber.id);
      await notify(before(7));

      expect(subjects()).toEqual([
        'FUTO Backups billing starts on 1 February 2027',
        'FUTO Backups billing starts on 1 February 2027',
      ]);
    });

    it('reminds again when the start date moves', async () => {
      await createPayer();

      await notify(before(30));
      await notify(before(7));
      env.BILLING_STARTS_AT = new Date(startsAt.getTime() + 7 * DAY);
      await notify(before(7));

      expect(subjects()).toEqual([
        'FUTO Backups billing starts on 1 February 2027',
        'Action needed: your backups stop in 7 days',
        'Action needed: your backups stop in 14 days',
      ]);
    });
  });

  describe('payments', () => {
    beforeEach(() => {
      env.BILLING_STARTS_AT = null;
    });

    it('emails when a payment fails and again when backups pause', async () => {
      const user = await createPayer();
      const failedAt = new Date('2027-03-01T10:00:00Z');
      const id = await subscribe(user.id, { paymentFailedAt: failedAt });

      await notify(new Date('2027-03-01T10:05:00Z'));
      await notify(new Date('2027-03-02T10:05:00Z'));
      await db
        .updateTable('billingSubscriptions')
        .set({ status: BillingStatus.Inactive, inactiveReason: BillingInactiveReason.PaymentFailed })
        .where('id', '=', id)
        .execute();
      await db
        .insertInto('billingStatusChanges')
        .values({
          billingSubscriptionId: id,
          fromStatus: BillingStatus.Active,
          toStatus: BillingStatus.Inactive,
          reason: 'grace period ended',
          changedAt: new Date('2027-03-09T01:00:00Z'),
        })
        .execute();
      await notify(new Date('2027-03-09T01:05:00Z'));
      await notify(new Date('2027-03-10T01:05:00Z'));

      expect(sent()).toEqual([
        expect.objectContaining({
          tag: 'billing-payment-failed',
          subject: 'Action needed: your FUTO Backups payment failed',
        }),
        expect.objectContaining({
          tag: 'billing-payment-paused',
          subject: 'Your FUTO Backups are paused: payment needed',
        }),
      ]);
      expect(sent()[0].textBody).toContain('Deadline: 8 March 2027');
      expect(sent()[0].textBody).toContain(
        'Your data is kept until at least 7 April 2027. After that we can delete it at any time, and it is deleted by 6 June 2027 at the latest.',
      );
      expect(sent()[1].textBody).toContain('kept until at least 8 April 2027');
      expect(sent()[1].textBody).toContain('deleted by 7 June 2027 at the latest');
    });

    it("shows what is owed, the card that failed and Stripe's reason", async () => {
      const user = await createPayer();
      await subscribe(user.id, { paymentFailedAt: new Date('2027-03-01T10:00:00Z') });
      provider.paymentFailures.set(`sub_${user.id}`, {
        amountDue: 1528,
        currency: 'usd',
        paymentUrl: 'https://invoice.example/in_1',
        card: { brand: 'visa', last4: '4242' },
        reason: 'Your card has expired.',
        needsAuthentication: false,
      });

      await notify(new Date('2027-03-01T10:05:00Z'));

      const [{ textBody }] = sent();
      expect(textBody).toContain('Amount due: $15.28');
      expect(textBody).toContain('Card: Visa ending in 4242');
      expect(textBody).toContain('Reason: Your card has expired.');
      expect(textBody).toContain('Update payment details');
      expect(textBody).toContain('pay this invoice with another card [https://invoice.example/in_1]');
    });

    it('sends people whose bank wants them to authenticate the payment to the invoice page', async () => {
      const user = await createPayer();
      await subscribe(user.id, { paymentFailedAt: new Date('2027-03-01T10:00:00Z') });
      provider.paymentFailures.set(`sub_${user.id}`, {
        amountDue: 1528,
        currency: 'usd',
        paymentUrl: 'https://invoice.example/in_1',
        card: null,
        reason: null,
        needsAuthentication: true,
      });

      await notify(new Date('2027-03-01T10:05:00Z'));

      const [{ textBody }] = sent();
      expect(textBody).toContain('Confirm payment [https://invoice.example/in_1]');
      expect(textBody).not.toContain('Reason:');
    });

    it('still emails when the payment details cannot be read', async () => {
      const user = await createPayer();
      await subscribe(user.id, { paymentFailedAt: new Date('2027-03-01T10:00:00Z') });
      jest.spyOn(provider, 'getPaymentFailure').mockRejectedValueOnce(new Error('provider unavailable'));

      await notify(new Date('2027-03-01T10:05:00Z'));

      expect(subjects()).toEqual(['Action needed: your FUTO Backups payment failed']);
      expect(sent()[0].textBody).not.toContain('Amount due');
    });

    it('does not suppress failed payment notices for subscription discounts', async () => {
      const user = await createPayer({ billing: false });
      await subscribe(user.id, { paymentFailedAt: new Date('2027-03-01T10:00:00Z') });
      await db
        .insertInto('billingEntitlements')
        .values({
          userId: user.id,
          requiresSubscription: true,
          reason: 'test',
          createdBy: 'test-admin',
          createdAt: before(60),
        })
        .execute();

      await notify(new Date('2027-03-01T10:05:00Z'));

      expect(subjects()).toEqual(['Action needed: your FUTO Backups payment failed']);
    });

    it('does not email about a failed payment while the payer has free storage', async () => {
      const user = await createPayer({ name: 'futo', billing: false });
      await subscribe(user.id, { paymentFailedAt: new Date('2027-03-01T10:00:00Z') });
      await db
        .insertInto('billingEntitlements')
        .values({ domain: 'example.com', reason: 'test', createdBy: 'test-admin', createdAt: before(60) })
        .execute();

      await notify(new Date('2027-03-01T10:05:00Z'));

      expect(sent()).toEqual([]);
    });

    it('emails again for a later failed payment', async () => {
      const user = await createPayer();
      const id = await subscribe(user.id, { paymentFailedAt: new Date('2027-03-01T10:00:00Z') });

      await notify(new Date('2027-03-01T10:05:00Z'));
      await db
        .updateTable('billingSubscriptions')
        .set({ paymentFailedAt: new Date('2027-04-01T10:00:00Z') })
        .where('id', '=', id)
        .execute();
      await notify(new Date('2027-04-01T10:05:00Z'));

      expect(subjects()).toEqual([
        'Action needed: your FUTO Backups payment failed',
        'Action needed: your FUTO Backups payment failed',
      ]);
    });

    it('does not email about backups paused long ago', async () => {
      const user = await createPayer();
      await subscribe(
        user.id,
        { status: BillingStatus.Inactive, inactiveReason: BillingInactiveReason.PaymentFailed },
        [{ toStatus: BillingStatus.Inactive, changedAt: new Date('2027-01-01T00:00:00Z') }],
      );

      await notify(new Date('2027-03-01T00:00:00Z'));

      expect(sent()).toEqual([]);
    });

    it('skips bounced addresses and retries once the suppression is lifted', async () => {
      const user = await createPayer();
      await subscribe(user.id, { paymentFailedAt: new Date('2027-03-01T10:00:00Z') });
      await db
        .insertInto('emailSuppressions')
        .values({ email: 'foo@example.com', reason: 'bounced', source: 'test' })
        .execute();

      await notify(new Date('2027-03-01T10:05:00Z'));
      expect(sent()).toEqual([]);
      await db.deleteFrom('emailSuppressions').execute();
      await notify(new Date('2027-03-01T10:15:00Z'));

      expect(subjects()).toEqual(['Action needed: your FUTO Backups payment failed']);
    });
  });

  describe('cancellation', () => {
    beforeEach(() => {
      env.BILLING_STARTS_AT = null;
    });

    it.each([undefined, false, true])(
      'shows full storage in both cancellation emails (keepMinimum: %s)',
      async (keepMinimum) => {
        env.BILLING_STARTS_AT = new Date('2027-01-01T00:00:00Z');
        const user = await createPayer();
        await testUtils.createRepository(user.id, 'documents');
        if (keepMinimum !== undefined) {
          await db
            .insertInto('billingEntitlements')
            .values({
              userId: user.id,
              requiresSubscription: true,
              keepMinimum,
              freeGigabytes: 3000,
              reason: 'test',
              createdBy: 'test-admin',
              createdAt: before(60),
            })
            .execute();
        }
        const cancelAt = new Date('2027-03-20T00:00:00Z');
        const id = await subscribe(user.id, { cancelAt });

        await notify(new Date('2027-03-05T00:00:00Z'));
        await notify(new Date('2027-03-06T00:00:00Z'));
        await db
          .updateTable('billingSubscriptions')
          .set({ status: BillingStatus.Inactive, inactiveReason: BillingInactiveReason.Cancelled, endedAt: cancelAt })
          .where('id', '=', id)
          .execute();
        await notify(new Date('2027-03-20T00:10:00Z'));
        await notify(new Date('2027-03-21T00:10:00Z'));

        expect(sent()).toEqual([
          expect.objectContaining({
            tag: 'billing-cancellation-scheduled',
            subject: 'You cancelled your FUTO Backups subscription',
          }),
          expect.objectContaining({
            tag: 'billing-cancellation-ended',
            subject: 'Your FUTO Backups subscription has ended',
          }),
        ]);
        for (const { textBody } of sent()) {
          expect(textBody).toContain('2 backups with 2 TB of billable data');
          expect(textBody).toContain('20 March 2027');
        }
        expect(sent()[0].textBody).toContain('After 20 March 2027, backups and restores stop');
        for (const { textBody } of sent()) {
          expect(textBody).toContain('kept until at least 19 April 2027');
          expect(textBody).toContain('deleted by 18 June 2027 at the latest');
        }
        expect(sent()[1].textBody).toContain('so backups and restores have stopped');
      },
    );

    it('does not claim backups stop while billing has no start date', async () => {
      const user = await createPayer();
      const cancelAt = new Date('2027-03-20T00:00:00Z');
      const id = await subscribe(user.id, { cancelAt });

      await notify(new Date('2027-03-05T00:00:00Z'));
      await db
        .updateTable('billingSubscriptions')
        .set({ status: BillingStatus.Inactive, inactiveReason: BillingInactiveReason.Cancelled, endedAt: cancelAt })
        .where('id', '=', id)
        .execute();
      await notify(new Date('2027-03-20T00:10:00Z'));

      expect(sent()).toHaveLength(2);
      for (const { textBody } of sent()) {
        expect(textBody).toContain("Billing hasn't started yet, so backups and restores keep working.");
        expect(textBody).not.toContain('stopped');
        expect(textBody).not.toContain('kept until');
      }
    });

    it('says backups keep working until billing starts when the subscription ends before it', async () => {
      env.BILLING_STARTS_AT = new Date('2027-04-01T00:00:00Z');
      const user = await createPayer();
      const cancelAt = new Date('2027-03-20T00:00:00Z');
      const id = await subscribe(user.id, { cancelAt });

      await notify(new Date('2027-03-05T00:00:00Z'));
      await db
        .updateTable('billingSubscriptions')
        .set({ status: BillingStatus.Inactive, inactiveReason: BillingInactiveReason.Cancelled, endedAt: cancelAt })
        .where('id', '=', id)
        .execute();
      await notify(new Date('2027-03-20T00:10:00Z'));

      const cancellations = sent().filter(({ tag }) => tag.startsWith('billing-cancellation'));
      expect(cancellations).toHaveLength(2);
      for (const { textBody } of cancellations) {
        expect(textBody).toContain('keep working until it starts on 1 April 2027');
        expect(textBody).not.toContain('After 20 March 2027');
        expect(textBody).not.toContain('have stopped');
      }
    });

    it('counts the family it pays for', async () => {
      const owner = await createPayer({ name: 'owner' });
      const member = await createPayer({ name: 'member', storedBytes: TB });
      await testUtils.joinFamily(member.id, owner.id);
      await subscribe(owner.id, { cancelAt: new Date('2027-03-20T00:00:00Z') });

      await notify(new Date('2027-03-05T00:00:00Z'));

      expect(sent()).toEqual([expect.objectContaining({ to: 'owner@example.com' })]);
      expect(sent()[0].textBody).toContain('2 backups with 3 TB of billable data');
    });

    it('does not email when a subscription that never started expires', async () => {
      const user = await createPayer();
      await subscribe(
        user.id,
        {
          status: BillingStatus.Inactive,
          inactiveReason: BillingInactiveReason.Cancelled,
          endedAt: new Date('2027-03-01T00:00:00Z'),
        },
        [{ toStatus: BillingStatus.New, changedAt: new Date('2027-02-28T00:00:00Z') }],
      );

      await notify(new Date('2027-03-01T00:10:00Z'));

      expect(sent()).toEqual([]);
    });

    it('does not email about an old subscription once the payer subscribed again', async () => {
      const user = await createPayer();
      const customer = await db
        .insertInto('billingCustomers')
        .values({ userId: user.id, provider: BillingProviderName.Fake, providerCustomerId: 'cus_again' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const base = {
        billingCustomerId: customer.id,
        provider: BillingProviderName.Fake,
        providerPriceId: 'price_1',
        route: BillingRoute.ProviderMerchant,
        currency: 'usd',
        currentPeriodStart: new Date('2027-03-02T00:00:00Z'),
        currentPeriodEnd: new Date('2027-04-02T00:00:00Z'),
        syncedAt: new Date(),
      };
      const old = await db
        .insertInto('billingSubscriptions')
        .values({
          ...base,
          providerSubscriptionId: 'sub_old',
          status: BillingStatus.Inactive,
          inactiveReason: BillingInactiveReason.Cancelled,
          startedAt: new Date('2027-01-01T00:00:00Z'),
          endedAt: new Date('2027-03-01T00:00:00Z'),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('billingStatusChanges')
        .values({
          billingSubscriptionId: old.id,
          fromStatus: null,
          toStatus: BillingStatus.Active,
          reason: 'test',
          changedAt: new Date('2027-01-01T00:00:00Z'),
        })
        .execute();
      await db
        .insertInto('billingSubscriptions')
        .values({
          ...base,
          providerSubscriptionId: 'sub_new',
          status: BillingStatus.Active,
          startedAt: new Date('2027-03-02T00:00:00Z'),
        })
        .execute();

      await notify(new Date('2027-03-02T00:10:00Z'));

      expect(sent()).toEqual([]);
    });
  });

  it('sends nothing while billing or email is turned off', async () => {
    const user = await createPayer();
    await subscribe(user.id, { paymentFailedAt: new Date() });

    provider.enabled = false;
    await app.get(BillingNoticeService).sendNotices();
    provider.enabled = true;
    email.isEnabled.mockReturnValueOnce(false);
    await app.get(BillingNoticeService).sendNotices();

    expect(sent()).toEqual([]);
  });
});
