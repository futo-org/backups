import { LoggerRepository, MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Kysely, sql } from 'kysely';
import { env } from 'src/env.js';
import { BillingProviderRepository, ProviderSubscription } from 'src/repositories/billingProvider.repository.js';
import {
  BillingEvidenceSource,
  BillingInactiveReason,
  BillingProviderName,
  BillingRoute,
  BillingStatus,
} from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { BillingSubscriptionService } from 'src/services/billingSubscription.service.js';
import { getKyselyConfig } from 'src/utils/database.js';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../src/app.module.js';
import { FakeBillingProvider } from './fakeBillingProvider.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

const DAY = 86_400_000;
const unpaid = {
  status: BillingStatus.Inactive,
  inactiveReason: BillingInactiveReason.PaymentFailed,
  paymentFailing: true,
};

const pastDue = { status: BillingStatus.Active, inactiveReason: null, paymentFailing: true };

describe('Billing (e2e)', () => {
  let app: INestApplication<App>;
  let db: Kysely<DB>;
  let provider: FakeBillingProvider;
  let subscriptions: BillingSubscriptionService;
  let cookie: string;
  let userId: string;

  const checkout = (country = 'GB') =>
    request(app.getHttpServer()).post('/api/billing/checkout').set('Cookie', cookie).send({ country });

  const deliver = (
    event: { id: string; type: string; subscriptionId?: string; invoiceId?: string; problem?: string },
    signature = 'valid',
  ) =>
    request(app.getHttpServer())
      .post('/api/billing/stripe-webhook')
      .set('X-Fake-Signature', signature)
      .set('Content-Type', 'application/json')
      .send(
        JSON.stringify({
          subscriptionId: null,
          invoiceId: null,
          problem: null,
          occurredAt: new Date().toISOString(),
          ...event,
        }),
      );

  const waitForLockOrSettlement = async (hasSettled: () => boolean) => {
    while (!hasSettled()) {
      const { rows } = await sql<{
        waiting: number;
      }>`SELECT count(*)::int AS waiting FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`.execute(db);

      if (rows[0].waiting > 0) {
        return;
      }

      await new Promise((resolve) => setImmediate(resolve));
    }
  };

  const pay = (body: Record<string, string>, path = '/api/billing/subscription') =>
    request(app.getHttpServer()).post(path).set('Cookie', cookie).send(body);

  const getBillingUsage = async (session = cookie) => {
    const { body } = await request(app.getHttpServer()).get('/api/billing/usage').set('Cookie', session).expect(200);

    return body;
  };

  const postBilling = (path: string, body: object = {}, session = cookie) =>
    request(app.getHttpServer()).post(`/api/billing/${path}`).set('Cookie', session).send(body);

  const getBilling = async (session = cookie) => {
    const { body } = await request(app.getHttpServer()).get('/api/billing').set('Cookie', session).expect(200);

    return body;
  };

  const subscribe = async (overrides: Partial<ProviderSubscription> = {}) => {
    await checkout().expect(201);
    const now = Date.now();
    provider.subscriptions.set('sub_1', {
      providerSubscriptionId: 'sub_1',
      providerPriceId: 'price_1',
      providerCustomerId: provider.customers.get('foo')!,
      sub: 'foo',
      route: BillingRoute.ProviderMerchant,
      status: BillingStatus.Active,
      inactiveReason: null,
      paymentFailing: false,
      currency: 'usd',
      startedAt: new Date(now - 10 * DAY),
      currentPeriodStart: new Date(now - 10 * DAY),
      currentPeriodEnd: new Date(now + 20 * DAY),
      cancelAt: null,
      endedAt: null,
      billingCountry: null,
      ...overrides,
    });

    await deliver({ id: `evt_${now}`, type: 'customer.subscription.created', subscriptionId: 'sub_1' }).expect(204);
  };

  beforeAll(async () => {
    provider = new FakeBillingProvider();
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      controllers,
      providers: [MetricService, ...providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .overrideProvider(BillingProviderRepository)
      .useValue(provider)
      .compile();

    app = moduleFixture.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('/api');
    await app.init();
    db = new Kysely(getKyselyConfig());
    subscriptions = app.get(BillingSubscriptionService);
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  });

  beforeEach(async () => {
    await testUtils.resetDatabase();
    Object.assign(provider, new FakeBillingProvider());
    env.BILLING_STARTS_AT = null;
    env.BILLING_SELF_MANAGED_COUNTRIES = ['US'];
    const { user, session } = await testUtils.createUser();
    cookie = `yucca-access-token=${session.accessToken}`;
    userId = user.id;
    await testUtils.setFeatureOverride(userId, 'billing', true);
  });

  describe('checkout', () => {
    it('requires the billing feature, while still showing the billing status', async () => {
      await testUtils.setFeatureOverride(userId, 'billing', false);

      await checkout().expect(403);
      await expect(getBilling()).resolves.toMatchObject({ status: null });
    });

    it('links a returning person to the provider customer they had before their account was deleted', async () => {
      provider.customers.set('foo', 'cus_returning');
      await db
        .insertInto('billingCustomers')
        .values({ userId: null, provider: BillingProviderName.Fake, providerCustomerId: 'cus_returning' })
        .execute();

      await checkout().expect(201);

      const customers = await db.selectFrom('billingCustomers').select(['userId', 'providerCustomerId']).execute();
      expect(customers).toEqual([{ userId, providerCustomerId: 'cus_returning' }]);
    });

    it('tells a user in an unsupported country before asking for payment details', async () => {
      const { body } = await checkout('RU').expect(422);

      expect(body.message).toBe('FUTO Backups cannot take payments from Russia yet');
      expect(provider.checkouts).toHaveLength(0);
    });

    it('refuses an unsupported country given under a retired code', async () => {
      await checkout('SU').expect(422);

      expect(provider.checkouts).toHaveLength(0);
    });

    it('treats a retired country code as its current one', async () => {
      await checkout('uk').expect(201);

      expect(provider.checkouts.map(({ country }) => country)).toEqual(['GB']);
    });

    it('refuses a code that is not a country', async () => {
      for (const country of ['EU', 'UN', 'ZZ', 'AA']) {
        const { body } = await checkout(country).expect(400);
        expect(JSON.stringify(body)).toContain('Select the country of your billing address');
      }

      expect(provider.checkouts).toHaveLength(0);
    });

    it("opens Stripe's page for merchant-of-record countries and the card form here for self-payment ones", async () => {
      const { body: here } = await checkout('US').expect(201);
      const { body: away } = await checkout('DE').expect(201);

      expect(here).toEqual({
        url: null,
        payment: {
          publishableKey: 'pk_test_fake',
          customerSessionClientSecret: `cuss_${provider.customers.get('foo')}`,
        },
      });

      expect(away).toEqual({ url: 'https://checkout.example/1', payment: null });
    });

    it('creates no checkout session or tax evidence for a self-payment country until the card is paid', async () => {
      await checkout('US').expect(201);
      await checkout('US').expect(201);

      expect(provider.checkouts).toHaveLength(0);
      expect(await db.selectFrom('billingTaxEvidence').selectAll().execute()).toHaveLength(0);
    });

    it('checks self-payment countries before the countries Stripe refuses', async () => {
      env.BILLING_SELF_MANAGED_COUNTRIES = ['US', 'RU'];

      const { body } = await checkout('RU').expect(201);

      expect(body.payment).not.toBeNull();
    });

    it('reuses one customer however often checkout is started', async () => {
      await checkout().expect(201);
      await checkout().expect(201);

      const customers = await db.selectFrom('billingCustomers').selectAll().execute();
      expect(customers).toHaveLength(1);
      expect(provider.customers.size).toBe(1);
    });

    it('stores no tax evidence for a country Stripe sells to as merchant of record', async () => {
      await subscribe({ route: BillingRoute.ProviderMerchant, billingCountry: 'GB' });

      expect(await db.selectFrom('billingTaxEvidence').selectAll().execute()).toEqual([]);
    });

    it("tags Stripe's checkout with the account's sub and returns to the chosen country", async () => {
      await checkout('DE').expect(201);

      expect(provider.checkouts).toEqual([expect.objectContaining({ sub: 'foo', country: 'DE' })]);
    });

    it('lists the countries checkout accepts and where each pays', async () => {
      const { body } = await request(app.getHttpServer())
        .get('/api/billing/countries')
        .set('Cookie', cookie)
        .expect(200);
      const codes = body.countries.map(({ code }: { code: string }) => code);

      expect(body.countries).toContainEqual({ code: 'GB', supported: true, route: BillingRoute.ProviderMerchant });
      expect(body.countries).toContainEqual({ code: 'US', supported: true, route: BillingRoute.SelfManaged });
      expect(body.countries).toContainEqual({ code: 'RU', supported: false, route: null });
      expect(codes).not.toContain('EU');
      expect(codes).not.toContain('UK');
      await checkout('XK').expect(422);
    });

    it('refuses to start a second subscription while one is open', async () => {
      await subscribe();

      const { body } = await checkout().expect(409);

      expect(body.message).toBe('The account already has an active subscription');
      expect(provider.checkouts).toHaveLength(1);
    });
  });

  describe('paying on the billing page', () => {
    beforeEach(() => {
      provider.confirmationTokens.set('ctoken_ok', {
        country: 'US',
        postcode: '94105',
        cardCountry: 'CA',
        outcome: 'succeeded',
      });
    });

    it("subscribes with the card form's token, without leaving the page", async () => {
      await checkout('US').expect(201);

      const { body } = await pay({ country: 'US', confirmationToken: 'ctoken_ok' }).expect(200);

      expect(body).toEqual({ status: 'active', subscription: 'sub_paid_1', clientSecret: null });
      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active, route: BillingRoute.SelfManaged });
    });

    it("keeps the customer's declared address and the card's issuing country as separate tax evidence", async () => {
      await pay({ country: 'US', confirmationToken: 'ctoken_ok' }).expect(200);

      const evidence = await db.selectFrom('billingTaxEvidence').selectAll().orderBy('source').execute();
      expect(evidence).toEqual([
        expect.objectContaining({
          source: BillingEvidenceSource.Customer,
          billingCountry: 'US',
          billingPostcode: '94105',
        }),
        expect.objectContaining({
          source: BillingEvidenceSource.Provider,
          billingCountry: 'CA',
          billingPostcode: null,
        }),
      ]);
    });

    it('stores only the declared address when the card has no issuing country', async () => {
      provider.confirmationTokens.set('ctoken_unknown', { country: 'US', outcome: 'succeeded' });

      await pay({ country: 'US', confirmationToken: 'ctoken_unknown' }).expect(200);

      const evidence = await db.selectFrom('billingTaxEvidence').selectAll().execute();
      expect(evidence.map(({ source }) => source)).toEqual([BillingEvidenceSource.Customer]);
    });

    it.each([
      ['the address the gateway saw, not one the client sent', '9.9.9.9, 203.0.113.7', '203.0.113.7'],
      ['the only forwarded address', '2001:db8::7', '2001:db8::7'],
    ])('stores %s as the IP address', async (_, forwarded, ipAddress) => {
      await pay({ country: 'US', confirmationToken: 'ctoken_ok' }).set('X-Forwarded-For', forwarded).expect(200);

      const evidence = await db
        .selectFrom('billingTaxEvidence')
        .selectAll()
        .where('source', '=', BillingEvidenceSource.Customer)
        .executeTakeFirstOrThrow();
      expect(evidence.ipAddress).toBe(ipAddress);
    });

    it('refuses a card billed in another country before creating a subscription', async () => {
      provider.confirmationTokens.set('ctoken_gb', { country: 'GB', outcome: 'succeeded' });

      const { body } = await pay({ country: 'US', confirmationToken: 'ctoken_gb' }).expect(422);

      expect(body.message).toContain('United Kingdom');
      expect(provider.subscriptions.size).toBe(0);
    });

    it("sends a merchant-of-record country to Stripe's page instead", async () => {
      await pay({ country: 'DE', confirmationToken: 'ctoken_ok' }).expect(422);

      expect(provider.subscriptions.size).toBe(0);
    });

    it('hands the bank check to the page, then finishes once it is done', async () => {
      provider.confirmationTokens.set('ctoken_3ds', { country: 'US', outcome: 'requires_action' });

      const { body: waiting } = await pay({ country: 'US', confirmationToken: 'ctoken_3ds' }).expect(200);
      expect(waiting).toEqual({
        status: 'requires_action',
        subscription: 'sub_paid_1',
        clientSecret: 'seti_sub_paid_1_secret',
      });

      const { body: done } = await pay({ subscription: 'sub_paid_1' }, '/api/billing/subscription/confirm').expect(200);
      expect(done).toMatchObject({ status: 'active' });
      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active });
    });

    it('shows why a card was declined and keeps no subscription', async () => {
      provider.confirmationTokens.set('ctoken_declined', { country: 'US', outcome: 'declined' });

      const { body } = await pay({ country: 'US', confirmationToken: 'ctoken_declined' }).expect(422);

      expect(body.message).toBe('Your card was declined.');
      expect(provider.subscriptions.get('sub_paid_1')!.status).toBe(BillingStatus.Inactive);
      expect(await getBilling()).toMatchObject({ status: null });
    });

    it("refuses to finish another account's payment", async () => {
      provider.confirmationTokens.set('ctoken_3ds', { country: 'US', outcome: 'requires_action' });
      await pay({ country: 'US', confirmationToken: 'ctoken_3ds' }).expect(200);
      provider.subscriptions.get('sub_paid_1')!.sub = 'someone-else';

      await pay({ subscription: 'sub_paid_1' }, '/api/billing/subscription/confirm').expect(404);
    });

    it('refuses to pay while a subscription is open', async () => {
      await subscribe();

      await pay({ country: 'US', confirmationToken: 'ctoken_ok' }).expect(409);
    });
  });

  describe('cancelling a subscription', () => {
    it('schedules cancellation at the end of the period without waiting for a webhook', async () => {
      await subscribe();
      const before = await getBilling();

      await request(app.getHttpServer()).post('/api/billing/subscription/cancel').set('Cookie', cookie).expect(204);

      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active, cancelAt: before.currentPeriodEnd });
    });

    it('refuses to cancel when the signed-in user has no open subscription', async () => {
      await subscribe();
      const other = await testUtils.createUser('Other', 'other@example.test', 'other');
      await testUtils.setFeatureOverride(other.user.id, 'billing', true);

      await request(app.getHttpServer())
        .post('/api/billing/subscription/cancel')
        .set('Cookie', `yucca-access-token=${other.session.accessToken}`)
        .expect(409);

      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active, cancelAt: null });
    });

    it('keeps the subscription on the same billing period when a scheduled cancellation is undone', async () => {
      await subscribe();
      const before = await getBilling();
      await request(app.getHttpServer()).post('/api/billing/subscription/cancel').set('Cookie', cookie).expect(204);

      await request(app.getHttpServer()).post('/api/billing/subscription/resume').set('Cookie', cookie).expect(204);

      expect(await getBilling()).toMatchObject({
        status: BillingStatus.Active,
        currentPeriodEnd: before.currentPeriodEnd,
        cancelAt: null,
      });
    });
  });

  describe('fixing a failed payment', () => {
    const openInvoice = {
      providerInvoiceId: 'in_1',
      providerSubscriptionId: 'sub_1',
      status: 'open',
      periodStart: new Date(Date.now() - 40 * DAY),
      periodEnd: new Date(Date.now() - 10 * DAY),
      subtotal: 2808,
      tax: 0,
      total: 2808,
      megabyteMonths: 2_202_010,
      currency: 'usd',
      documentUrl: null,
    };

    const selfManaged = { ...pastDue, route: BillingRoute.SelfManaged, billingCountry: 'US' };

    it('sends a Managed Payments subscriber to the provider, and back to a page that retries the payment', async () => {
      await subscribe({ ...pastDue, route: BillingRoute.ProviderMerchant });

      const { body } = await postBilling('payment-method/start').expect(201);

      const url = new URL(body.url);
      const returnUrl = new URL(url.searchParams.get('updatedReturnUrl')!);
      expect(url.pathname).toBe(`/${provider.customers.get('foo')}`);
      expect(returnUrl.searchParams.get('payment_method')).toBe('updated');
      expect(body.form).toBeNull();
    });

    it('takes a self-managed subscriber’s new card here, charges the overdue invoice and keeps the tax evidence', async () => {
      await subscribe(selfManaged);
      provider.invoices.set('in_1', { ...openInvoice });
      provider.declineInvoices = true;
      provider.confirmationTokens.set('ctoken_1', {
        country: 'US',
        postcode: '94105',
        cardCountry: 'CA',
        outcome: 'succeeded',
      });

      const { body: form } = await postBilling('payment-method/start').expect(201);
      const { body } = await postBilling('payment-method/replace', { confirmationToken: 'ctoken_1' }).expect(200);

      expect(form).toMatchObject({ url: null, form: { country: 'US' } });
      expect(body).toMatchObject({ status: 'replaced', clientSecret: null });
      expect(provider.invoices.get('in_1')).toMatchObject({ status: 'paid' });
      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active, paymentFailedAt: null });
      const evidence = await db.selectFrom('billingTaxEvidence').select(['source', 'billingCountry']).execute();
      expect(evidence).toEqual(
        expect.arrayContaining([
          { source: 'customer', billingCountry: 'US' },
          { source: 'provider', billingCountry: 'CA' },
        ]),
      );
    });

    it('waits for the bank check before charging the overdue invoice', async () => {
      await subscribe(selfManaged);
      provider.invoices.set('in_1', { ...openInvoice });
      provider.confirmationTokens.set('ctoken_1', { country: 'US', outcome: 'requires_action' });

      const { body } = await postBilling('payment-method/replace', { confirmationToken: 'ctoken_1' }).expect(200);
      expect(body).toMatchObject({ status: 'requires_action', clientSecret: expect.any(String) });
      expect(provider.invoices.get('in_1')).toMatchObject({ status: 'open' });

      await postBilling('payment-method/finish', { setupIntent: body.setupIntent }).expect(200);
      expect(provider.invoices.get('in_1')).toMatchObject({ status: 'paid' });
    });

    it.each([
      ['a declined card', { country: 'US', outcome: 'declined' as const }, 'Your card was declined.'],
      ['a card billed in another country', { country: 'GB', outcome: 'succeeded' as const }, /United Kingdom/],
    ])('refuses %s and charges nothing', async (_, token, message) => {
      await subscribe(selfManaged);
      provider.invoices.set('in_1', { ...openInvoice });
      provider.confirmationTokens.set('ctoken_1', token);

      const { body } = await postBilling('payment-method/replace', { confirmationToken: 'ctoken_1' }).expect(422);

      expect(body.message).toMatch(message);
      expect(provider.invoices.get('in_1')).toMatchObject({ status: 'open' });
    });

    it('does not take a card here for Managed Payments, or finish a card setup that is not for this subscription', async () => {
      await subscribe({ ...pastDue, route: BillingRoute.ProviderMerchant });
      provider.confirmationTokens.set('ctoken_1', { country: 'US', outcome: 'succeeded' });
      await postBilling('payment-method/replace', { confirmationToken: 'ctoken_1' }).expect(409);

      Object.assign(provider.subscriptions.get('sub_1')!, selfManaged);
      await deliver({ id: 'evt_route', type: 'customer.subscription.updated', subscriptionId: 'sub_1' }).expect(204);
      await postBilling('payment-method/finish', { setupIntent: 'seti_other' }).expect(404);
    });

    it.each([
      ['during the grace period', pastDue],
      ['after backups are paused', unpaid],
    ])('charges the overdue invoice and clears the failure %s, without waiting for a webhook', async (_, failure) => {
      await subscribe(failure);
      provider.invoices.set('in_1', { ...openInvoice });
      expect(await getBilling()).toMatchObject({ paymentFailedAt: expect.any(String) });

      const { body } = await postBilling('payment/retry').expect(200);

      expect(body).toMatchObject({ status: BillingStatus.Active, inactiveReason: null, paymentFailedAt: null });
      expect(provider.invoices.get('in_1')).toMatchObject({ status: 'paid' });
    });

    it('says why when the new card is declined, and keeps the failure', async () => {
      await subscribe(pastDue);
      provider.invoices.set('in_1', { ...openInvoice });
      provider.declineInvoices = true;

      const { body } = await postBilling('payment/retry').expect(422);

      expect(body.message).toBe('Your card has expired.');
      expect(await getBilling()).toMatchObject({ paymentFailedAt: expect.any(String) });
    });

    it('charges nothing for a user without a subscription', async () => {
      await subscribe(pastDue);
      provider.invoices.set('in_1', { ...openInvoice });
      const other = await testUtils.createUser('Other', 'other@example.test', 'other');
      await testUtils.setFeatureOverride(other.user.id, 'billing', true);

      await postBilling('payment/retry', {}, `yucca-access-token=${other.session.accessToken}`).expect(409);

      expect(provider.invoices.get('in_1')).toMatchObject({ status: 'open' });
    });
  });

  describe('provider events', () => {
    it('rejects an event with a bad signature', async () => {
      await deliver({ id: 'evt_bad', type: 'customer.subscription.created', subscriptionId: 'sub_1' }, 'forged').expect(
        400,
      );

      expect(await db.selectFrom('billingProviderEvents').selectAll().execute()).toHaveLength(0);
    });

    it('shows the subscription as active once the provider confirms it', async () => {
      await subscribe();

      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active, route: BillingRoute.ProviderMerchant });
      const subscription = await db.selectFrom('billingSubscriptions').select('id').executeTakeFirstOrThrow();
      const event = await db
        .selectFrom('billingProviderEvents')
        .select('billingSubscriptionId')
        .executeTakeFirstOrThrow();
      expect(event.billingSubscriptionId).toBe(subscription.id);
    });

    it('acknowledges an event for a subscription the provider no longer has', async () => {
      await deliver({ id: 'evt_gone', type: 'customer.subscription.deleted', subscriptionId: 'sub_gone' }).expect(204);

      expect(await db.selectFrom('billingProviderEvents').selectAll().execute()).toHaveLength(1);
    });

    it('acknowledges and logs an event it has nothing to apply for', async () => {
      const info = jest.spyOn(app.get(LoggerRepository), 'info');

      await deliver({ id: 'evt_refund', type: 'charge.refunded' }).expect(204);

      expect(await db.selectFrom('billingProviderEvents').selectAll().execute()).toHaveLength(1);
      expect(info).toHaveBeenCalledWith(expect.stringContaining('evt_refund (charge.refunded)'));
    });

    it('applies a redelivered event once', async () => {
      await subscribe();
      const reads = provider.subscriptionReads;

      await deliver({ id: 'evt_again', type: 'customer.subscription.updated', subscriptionId: 'sub_1' }).expect(204);
      await deliver({ id: 'evt_again', type: 'customer.subscription.updated', subscriptionId: 'sub_1' }).expect(204);

      expect(provider.subscriptionReads).toBe(reads + 1);
    });

    it('applies a redelivered event whose first delivery failed', async () => {
      await subscribe();
      const outage = jest.spyOn(provider, 'getSubscription').mockRejectedValueOnce(new Error('provider unavailable'));
      await deliver({ id: 'evt_retry', type: 'customer.subscription.created', subscriptionId: 'sub_1' }).expect(500);
      outage.mockRestore();

      await deliver({ id: 'evt_retry', type: 'customer.subscription.created', subscriptionId: 'sub_1' }).expect(204);

      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active });
      expect(await db.selectFrom('billingProviderEvents').select('providerEventId').execute()).toContainEqual({
        providerEventId: 'evt_retry',
      });
    });

    it('leaves a second subscription for the same customer at the provider for staff to review', async () => {
      await subscribe();
      provider.subscriptions.set('sub_2', { ...provider.subscriptions.get('sub_1')!, providerSubscriptionId: 'sub_2' });

      await deliver({ id: 'evt_second', type: 'customer.subscription.created', subscriptionId: 'sub_2' }).expect(204);

      expect(provider.subscriptions.get('sub_2')!.status).toBe(BillingStatus.Active);
      expect(provider.subscriptions.get('sub_1')!.status).toBe(BillingStatus.Active);
      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active });
    });

    it('keeps the later of two overlapping refreshes', async () => {
      await subscribe();
      const held = provider.holdNextRead();
      const older = subscriptions.syncSubscription('sub_1', 'older refresh');
      await held.started;
      Object.assign(provider.subscriptions.get('sub_1')!, unpaid);

      let newerSettled = false;
      const newer = subscriptions.syncSubscription('sub_1', 'newer refresh').finally(() => (newerSettled = true));
      await waitForLockOrSettlement(() => newerSettled);

      held.release();
      await Promise.all([older, newer]);

      expect(await getBilling()).toMatchObject({ status: BillingStatus.Inactive });
    });

    it('shows the open subscription when an older, ended one is synced after it', async () => {
      await subscribe();
      provider.subscriptions.set('sub_old', {
        ...provider.subscriptions.get('sub_1')!,
        providerSubscriptionId: 'sub_old',
        ...unpaid,
        inactiveReason: BillingInactiveReason.Cancelled,
        paymentFailing: false,
        startedAt: new Date(Date.now() - 60 * DAY),
        endedAt: new Date(Date.now() - 30 * DAY),
      });

      await deliver({ id: 'evt_old', type: 'customer.subscription.deleted', subscriptionId: 'sub_old' }).expect(204);

      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active });
    });

    it('applies a refresh even when the server that saved the last one had a clock ahead of this one', async () => {
      await subscribe();
      await db
        .updateTable('billingSubscriptions')
        .set({ syncedAt: new Date(Date.now() + 60_000) })
        .execute();
      Object.assign(provider.subscriptions.get('sub_1')!, unpaid);

      await deliver({ id: 'evt_failed', type: 'invoice.payment_failed', subscriptionId: 'sub_1' }).expect(204);

      expect(await getBilling()).toMatchObject({ status: BillingStatus.Inactive });
    });

    it('ends on the provider’s current state whatever order events arrive in', async () => {
      await subscribe();
      Object.assign(provider.subscriptions.get('sub_1')!, unpaid);

      await deliver({ id: 'evt_newer', type: 'invoice.payment_failed', subscriptionId: 'sub_1' }).expect(204);
      await deliver({ id: 'evt_older', type: 'customer.subscription.created', subscriptionId: 'sub_1' }).expect(204);

      expect(await getBilling()).toMatchObject({ status: BillingStatus.Inactive });
    });

    it('records each status change with a reason', async () => {
      await subscribe();
      Object.assign(provider.subscriptions.get('sub_1')!, unpaid);
      await deliver({ id: 'evt_failed', type: 'invoice.payment_failed', subscriptionId: 'sub_1' }).expect(204);

      const changes = await db.selectFrom('billingStatusChanges').selectAll().orderBy('changedAt').execute();
      expect(changes.map(({ fromStatus, toStatus, reason }) => ({ fromStatus, toStatus, reason }))).toEqual([
        { fromStatus: null, toStatus: BillingStatus.Active, reason: 'customer.subscription.created' },
        { fromStatus: BillingStatus.Active, toStatus: BillingStatus.Inactive, reason: 'invoice.payment_failed' },
      ]);
    });

    it('keeps the later of two overlapping invoice refreshes', async () => {
      await subscribe();
      const invoice = {
        providerInvoiceId: 'in_1',
        providerSubscriptionId: 'sub_1',
        status: 'draft',
        periodStart: new Date(Date.now() - 40 * DAY),
        periodEnd: new Date(Date.now() - 10 * DAY),
        subtotal: 0,
        tax: 0,
        total: 0,
        megabyteMonths: 0,
        currency: 'usd',
        documentUrl: null,
      };

      provider.invoices.set('in_1', invoice);
      const held = provider.holdNextRead();
      const older = deliver({ id: 'evt_created', type: 'invoice.created', invoiceId: 'in_1' }).then();
      await held.started;
      provider.invoices.set('in_1', { ...invoice, status: 'paid', megabyteMonths: 123, total: 77 });

      let newerSettled = false;
      const newer = deliver({ id: 'evt_paid', type: 'invoice.paid', invoiceId: 'in_1' })
        .then()
        .finally(() => (newerSettled = true));
      await waitForLockOrSettlement(() => newerSettled);

      held.release();
      await Promise.all([older, newer]);

      expect(await getBilling()).toEqual(
        expect.objectContaining({ statements: [expect.objectContaining({ status: 'paid', total: 77 })] }),
      );
    });

    it('keeps a statement for each invoice with the usage it covers', async () => {
      await subscribe();
      provider.invoices.set('in_1', {
        providerInvoiceId: 'in_1',
        providerSubscriptionId: 'sub_1',
        status: 'paid',
        periodStart: new Date(Date.now() - 40 * DAY),
        periodEnd: new Date(Date.now() - 10 * DAY),
        subtotal: 0,
        tax: 0,
        total: 0,
        megabyteMonths: 123,
        currency: 'usd',
        documentUrl: 'https://invoices.example/in_1.pdf',
      });

      await deliver({ id: 'evt_paid', type: 'invoice.paid', subscriptionId: 'sub_1', invoiceId: 'in_1' }).expect(204);

      expect(await getBilling()).toEqual(
        expect.objectContaining({
          statements: [
            expect.objectContaining({
              status: 'paid',
              megabyteMonths: 123,
              total: 0,
              documentUrl: 'https://invoices.example/in_1.pdf',
            }),
          ],
        }),
      );
    });

    it('accepts an event for an invoice that belongs to no subscription', async () => {
      await subscribe();
      provider.invoices.set('in_once', {
        providerInvoiceId: 'in_once',
        providerSubscriptionId: null,
        status: 'paid',
        periodStart: new Date(),
        periodEnd: new Date(),
        subtotal: 500,
        tax: 0,
        total: 500,
        megabyteMonths: 0,
        currency: 'usd',
        documentUrl: null,
      });

      await deliver({ id: 'evt_once', type: 'invoice.paid', invoiceId: 'in_once' }).expect(204);

      expect(await getBilling()).toEqual(expect.objectContaining({ statements: [] }));
    });

    it('keeps syncing when more subscriptions sync at once than the database has connections', async () => {
      const ids = Array.from({ length: 10 }, (_, index) => `sub_many_${index}`);

      for (const id of ids) {
        provider.subscriptions.set(id, {
          providerSubscriptionId: id,
          providerPriceId: 'price_1',
          providerCustomerId: 'cus_unlinked',
          sub: null,
          route: BillingRoute.ProviderMerchant,
          status: BillingStatus.Active,
          inactiveReason: null,
          paymentFailing: false,
          currency: 'usd',
          startedAt: new Date(),
          currentPeriodStart: new Date(),
          currentPeriodEnd: new Date(Date.now() + 30 * DAY),
          cancelAt: null,
          endedAt: null,
          billingCountry: null,
        });
      }

      let releaseReads!: () => void;
      const allReading = new Promise<void>((resolve) => (releaseReads = resolve));
      let reading = 0;
      const read = provider.getSubscription.bind(provider);
      const spy = jest.spyOn(provider, 'getSubscription').mockImplementation(async (id) => {
        if (++reading === ids.length) {
          releaseReads();
        }

        await allReading;
        return read(id);
      });

      try {
        await expect(Promise.all(ids.map((id) => subscriptions.syncSubscription(id, 'test')))).resolves.toHaveLength(
          ids.length,
        );
      } finally {
        spy.mockRestore();
      }
    }, 10_000);
  });

  describe('families', () => {
    let member: { id: string; cookie: string };
    let invite: string;

    const as = (session: string) => ({
      checkout: (country = 'GB') =>
        request(app.getHttpServer()).post('/api/billing/checkout').set('Cookie', session).send({ country }),
      pay: (confirmationToken: string) =>
        request(app.getHttpServer())
          .post('/api/billing/subscription')
          .set('Cookie', session)
          .send({ country: 'US', confirmationToken }),
      acceptInvite: () =>
        request(app.getHttpServer()).post('/api/family/join').set('Cookie', session).send({ token: invite }),
    });

    beforeEach(async () => {
      const { user, session } = await testUtils.createUser('Member', 'member@example.com', 'member');
      member = { id: user.id, cookie: `yucca-access-token=${session.accessToken}` };
      await testUtils.setFeatureOverride(user.id, 'billing', true);
      await testUtils.setFeatureOverride(userId, 'families', true);
      const { body } = await request(app.getHttpServer())
        .post('/api/family/invites')
        .set('Cookie', cookie)
        .send({ email: 'member@example.com' })
        .expect(201);
      invite = new URL(body.inviteUrl).searchParams.get('token')!;
      provider.confirmationTokens.set('ctoken_ok', { country: 'US', outcome: 'succeeded' });
      provider.confirmationTokens.set('ctoken_bank', { country: 'US', outcome: 'requires_action' });
    });

    it("refuses a member's checkout and card, and says who pays", async () => {
      await as(member.cookie).acceptInvite().expect(204);

      const { body } = await as(member.cookie).checkout().expect(403);
      await as(member.cookie).pay('ctoken_ok').expect(403);

      expect(body.message).toBe("foo pays for your family's storage, so you do not need a subscription.");
      expect(provider.checkouts).toEqual([]);
      expect(provider.subscriptions.size).toBe(0);
    });

    it('lets the owner of a family subscribe', async () => {
      await as(member.cookie).acceptInvite().expect(204);

      await as(cookie).checkout().expect(201);
    });

    it('tells a member who pays and whether backups are allowed, and shows them no family usage or statements', async () => {
      await as(member.cookie).acceptInvite().expect(204);

      await subscribe();
      expect(await getBilling(cookie)).toMatchObject({ payer: null, status: BillingStatus.Active });
      expect(await getBilling(member.cookie)).toMatchObject({
        payer: { name: 'foo', backupsAllowed: true },
        status: null,
        estimate: null,
        statements: [],
      });

      expect(await getBillingUsage(member.cookie)).toEqual({ periods: [] });

      await db
        .updateTable('billingSubscriptions')
        .set({ status: BillingStatus.Inactive, inactiveReason: BillingInactiveReason.PaymentFailed })
        .execute();
      expect(await getBilling(member.cookie)).toMatchObject({ payer: { name: 'foo', backupsAllowed: false } });
    });

    it('refuses to let a subscriber join, and says how to cancel', async () => {
      await as(member.cookie).pay('ctoken_ok').expect(200);

      const { body } = await as(member.cookie).acceptInvite().expect(409);

      expect(body.message).toBe(
        'You have a subscription. Cancel it on the billing page, then join this family once it has ended.',
      );

      const stays = await testUtils.getMembershipHistory(member.id);
      expect(stays.map(({ ownerId }) => ownerId)).toEqual([member.id]);
    });

    it('refuses to let someone join while a failed payment keeps their subscription open', async () => {
      await as(member.cookie).pay('ctoken_ok').expect(200);
      await db.updateTable('billingSubscriptions').set({ status: BillingStatus.Inactive }).execute();
      const listSubscriptions = jest.spyOn(provider, 'listSubscriptions').mockResolvedValue([]);

      await as(member.cookie).acceptInvite().expect(409);
      listSubscriptions.mockRestore();
    });

    it('says when someone who has cancelled can join', async () => {
      await as(member.cookie).pay('ctoken_ok').expect(200);
      await db
        .updateTable('billingSubscriptions')
        .set({ cancelAt: new Date('2027-01-15T10:00:00.000Z') })
        .execute();

      const { body } = await as(member.cookie).acceptInvite().expect(409);

      expect(body.message).toBe('Your subscription ends on 15 January 2027. You can join this family after that.');
    });

    it('refuses to let someone join while their bank is checking a payment', async () => {
      await as(member.cookie).pay('ctoken_bank').expect(200);

      const { body } = await as(member.cookie).acceptInvite().expect(409);

      expect(body.message).toBe(
        'Your bank is still checking a payment for your account. Try joining again in 15 minutes.',
      );
    });

    it('cancels a payment the bank has been checking for over 15 minutes, and lets its owner join', async () => {
      provider.now = new Date(Date.now() - 16 * 60_000);
      await as(member.cookie).pay('ctoken_bank').expect(200);
      provider.now = undefined;

      await as(member.cookie).acceptInvite().expect(204);

      expect(provider.subscriptions.get('sub_paid_1')!.endedAt).not.toBeNull();
    });

    it('closes an unfinished checkout when its owner joins', async () => {
      await as(member.cookie).checkout().expect(201);

      await as(member.cookie).acceptInvite().expect(204);

      expect(provider.sessions.get('cs_1')!.status).toBe('expired');
      const { expiresAt } = await db.selectFrom('billingCheckouts').select('expiresAt').executeTakeFirstOrThrow();
      expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
    });

    it('refuses to join when the checkout was paid before it could be closed', async () => {
      await as(member.cookie).checkout().expect(201);
      Object.assign(provider.sessions.get('cs_1')!, { status: 'complete', subscriptionId: 'sub_paid' });
      const providerCustomerId = provider.customers.get('member')!;
      await subscribe();
      provider.subscriptions.set('sub_paid', {
        ...provider.subscriptions.get('sub_1')!,
        providerSubscriptionId: 'sub_paid',
        providerCustomerId,
        sub: 'member',
      });

      await as(member.cookie).acceptInvite().expect(409);
    });

    it('leaves the checkout open when the invite is no longer valid', async () => {
      await as(member.cookie).checkout().expect(201);
      invite = 'nope';

      await as(member.cookie).acceptInvite().expect(404);

      expect(provider.sessions.get('cs_1')!.status).toBe('open');
    });
  });

  describe('billing country', () => {
    it.each(['DE', 'RU'])(
      'keeps a self-payment subscription billed in %s, and logs it for staff to review',
      async (billingCountry) => {
        const warn = jest.spyOn(app.get(LoggerRepository), 'warn');

        try {
          await subscribe({ route: BillingRoute.SelfManaged, billingCountry });

          expect(provider.subscriptions.get('sub_1')!.endedAt).toBeNull();
          expect(await getBilling()).toMatchObject({ status: BillingStatus.Active, inactiveReason: null });
          expect(warn).toHaveBeenCalledWith(expect.stringContaining('sub_1 needs billing country review'));
        } finally {
          warn.mockRestore();
        }
      },
    );

    it('keeps a self-payment subscription billed in its own country', async () => {
      await subscribe({ route: BillingRoute.SelfManaged, billingCountry: 'US' });

      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active, inactiveReason: null });
    });

    it("leaves a subscription sold through Stripe's page alone, as Stripe checks its country", async () => {
      await subscribe({ route: BillingRoute.ProviderMerchant, billingCountry: 'US' });

      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active, inactiveReason: null });
      expect(provider.subscriptions.get('sub_1')!.status).toBe(BillingStatus.Active);
    });
  });
});
