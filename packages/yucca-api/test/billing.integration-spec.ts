import { LoggerRepository, MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Test, TestingModule } from '@nestjs/testing';
import { Kysely, sql } from 'kysely';
import { BILLING_RETENTION_DAYS, MB, MB_PER_TB } from 'src/constants.js';
import { DatabaseLock } from 'src/enum.js';
import { env } from 'src/env.js';
import { BillingDashboardRepository } from 'src/repositories/billingDashboard.repository.js';
import { BillingProviderRepository, ProviderSubscription } from 'src/repositories/billingProvider.repository.js';
import { BillingUsageRepository } from 'src/repositories/billingUsage.repository.js';
import {
  BillingEvidenceSource,
  BillingInactiveReason,
  BillingProviderName,
  BillingRoute,
  BillingStatus,
  TicketAction,
} from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { BillingSubscriptionService } from 'src/services/billingSubscription.service.js';
import { BillingUsageService } from 'src/services/billingUsage.service.js';
import { BetaInvitesService } from 'src/services/worker/betaInvites.service.js';
import { BillingUsageJobService } from 'src/services/worker/billingUsageJob.service.js';
import { InviteMetricsService } from 'src/services/worker/inviteMetrics.service.js';
import { MetricsService } from 'src/services/worker/metrics.service.js';
import { getKyselyConfig } from 'src/utils/database.js';
import { addUtcDays, dayMegabyteMonths, startOfUtcDay, toUtcDay } from 'src/utils/usageMath.js';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../src/modules/api.module.js';
import { imports as workerImports, providers as workerProviders } from '../src/modules/worker.module.js';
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

const paidInvoice = (providerInvoiceId: string, paidAt: Date | null) => ({
  providerInvoiceId,
  providerSubscriptionId: 'sub_1',
  status: 'paid',
  periodStart: new Date(Date.now() - 40 * DAY),
  periodEnd: new Date(Date.now() - 10 * DAY),
  subtotal: 50,
  tax: 0,
  total: 50,
  megabyteMonths: 10,
  currency: 'usd',
  documentUrl: null,
  paidAt,
});

describe('Billing (e2e)', () => {
  let app: INestApplication<App>;
  let workerApp: INestApplication;
  let db: Kysely<DB>;
  let provider: FakeBillingProvider;
  let subscriptions: BillingSubscriptionService;
  let usage: BillingUsageService;
  let workerUsage: BillingUsageService;
  let usageJob: BillingUsageJobService;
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

  const confirmIp = async (forUserId = userId) => {
    const user = await db
      .selectFrom('users')
      .select(['id', 'sub', 'email'])
      .where('id', '=', forUserId)
      .executeTakeFirstOrThrow();
    const providerCustomerId = await provider.findOrCreateCustomer({ sub: user.sub, email: user.email });
    const confirmed = { confirmedIp: '192.0.2.1', confirmedIpAt: new Date() };
    await db
      .insertInto('billingCustomers')
      .values({ userId: user.id, provider: provider.name, providerCustomerId, ...confirmed })
      .onConflict((oc) => oc.column('userId').doUpdateSet(confirmed))
      .execute();
  };

  const postBilling = (path: string, body: object = {}, session = cookie) =>
    request(app.getHttpServer()).post(`/api/billing/${path}`).set('Cookie', session).send(body);

  const createOwnRepository = () =>
    request(app.getHttpServer()).post('/api/repository').set('Cookie', cookie).send({ name: 'backup', worm: false });

  const getPricing = () => request(app.getHttpServer()).get('/api/billing/pricing').expect(200);

  const getBilling = async (session = cookie) => {
    const { body } = await request(app.getHttpServer()).get('/api/billing').set('Cookie', session).expect(200);

    return body;
  };

  const addProviderSubscription = (overrides: Partial<ProviderSubscription> = {}) => {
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
  };

  const subscribe = async (overrides: Partial<ProviderSubscription> = {}) => {
    await checkout().expect(201);
    addProviderSubscription(overrides);

    await deliver({ id: `evt_${Date.now()}`, type: 'customer.subscription.created', subscriptionId: 'sub_1' }).expect(
      204,
    );
  };

  const completeCheckoutWhileClosing = () => {
    jest.spyOn(provider, 'closeCheckout').mockImplementationOnce((checkoutId) => {
      provider.sessions.set(checkoutId, { ...provider.sessions.get(checkoutId)!, status: 'complete' });
      addProviderSubscription();

      return Promise.resolve();
    });
  };

  const recordMeterAt = async (repositoryId: string, timestamp: Date, sizeBytes: number, objectCount: number) => {
    const owner = await db
      .selectFrom('repositories')
      .innerJoin('connections', 'connections.id', 'repositories.connectionId')
      .select([
        'repositories.storageClusterCode',
        'repositories.userId',
        'repositories.connectionId',
        'connections.type as connectionType',
      ])
      .where('repositories.id', '=', repositoryId)
      .executeTakeFirstOrThrow();
    const reading = { repositoryId, sizeBytes, objectCount, storageClusterCode: owner.storageClusterCode, timestamp };
    await db
      .insertInto('repositoryMeter')
      .values(reading)
      .onConflict((oc) => oc.column('repositoryId').doUpdateSet(reading))
      .execute();
    await db
      .insertInto('repositoryMeterHistory')
      .values({ ...reading, ...owner })
      .execute();
  };

  const recordMeter = async (day: string, sizeBytes: number, objectCount: number) => {
    const repository = await db
      .selectFrom('repositories')
      .select('id')
      .where('userId', '=', userId)
      .executeTakeFirstOrThrow();
    await recordMeterAt(repository.id, new Date(startOfUtcDay(day).getTime() + DAY / 2), sizeBytes, objectCount);
  };

  const deleteRepository = async (repositoryId: string) => {
    const ticket = await testUtils.createActiveTicket(userId, repositoryId, TicketAction.DeleteRepository);

    await request(app.getHttpServer())
      .delete(`/api/repository/${repositoryId}?ticketId=${ticket.id}`)
      .set('Cookie', `yucca-ticket-token=${ticket.token}`)
      .expect(200);
  };

  const deleteConnection = async (connectionId: string) => {
    const ticket = await testUtils.createActiveConnectionTicket(userId, connectionId);

    await request(app.getHttpServer())
      .delete(`/api/connections/${connectionId}/with-backups?ticketId=${ticket.id}`)
      .set('Cookie', `yucca-ticket-token=${ticket.token}`)
      .expect(204);
  };

  const reportOneDay = async (overrides: Partial<ProviderSubscription> = {}) => {
    const today = toUtcDay(new Date());
    await subscribe({ startedAt: startOfUtcDay(addUtcDays(today, -1)), ...overrides });
    await testUtils.createRepository(userId);
    await recordMeter(addUtcDays(today, -1), 1000 * MB, 10);
    await recordMeter(today, 1000 * MB, 10);

    await usage.runJobs(new Date());

    return provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths);
  };

  const getPaidAt = async () =>
    db.selectFrom('billingStatements').select(['providerInvoiceId', 'paidAt']).orderBy('providerInvoiceId').execute();

  const getUsageRecords = async () => {
    const records = await db.selectFrom('billingUsageRecords').selectAll().orderBy('day').execute();

    return records.map(({ day, megabyteMonths }) => ({ day: toUtcDay(day), megabyteMonths: Number(megabyteMonths) }));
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
    usage = app.get(BillingUsageService);

    const workerFixture = await Test.createTestingModule({
      imports: workerImports,
      providers: [MetricService, ...workerProviders],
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
      .compile();

    workerApp = workerFixture.createNestApplication();
    await workerApp.init();
    workerUsage = workerApp.get(BillingUsageService);
    usageJob = workerApp.get(BillingUsageJobService);
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
    await workerApp.close();
  });

  beforeEach(async () => {
    await testUtils.resetDatabase();
    await db.deleteFrom('repositoryMeter').execute();
    Object.assign(provider, new FakeBillingProvider());
    env.BILLING_STARTS_AT = null;
    env.BILLING_SELF_MANAGED_COUNTRIES = ['US'];
    env.BILLING_MINIMUM_MEGABYTE_MONTHS = 0;
    env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = null;
    env.BILLING_MINIMUM_CHARGE = 0;
    env.BILLING_MAX_CARRIED_PERIODS = 2;
    const { user, session } = await testUtils.createUser();
    cookie = `yucca-access-token=${session.accessToken}`;
    userId = user.id;
    await testUtils.setFeatureOverride(userId, 'billing', true);
  });

  describe('public pricing', () => {
    it('shows the current price without signing in, and reads it again once the provider is back', async () => {
      provider.failCurrentPrice = true;
      try {
        const { body: failed, headers: failedHeaders } = await getPricing();
        expect(failedHeaders['cache-control']).toBe('no-store');
        expect(failed).toMatchObject({
          pricePerTerabyteMonth: null,
          currency: null,
          minimumMegabyteMonthsCharge: null,
        });
      } finally {
        provider.failCurrentPrice = false;
      }

      const { body, headers } = await getPricing();

      expect(headers['cache-control']).toBe('public, max-age=300');
      expect(Object.keys(body).toSorted()).toEqual([
        'currency',
        'minimumMegabyteMonths',
        'minimumMegabyteMonthsCharge',
        'pricePerTerabyteMonth',
        'startsAt',
      ]);
      expect(body).toMatchObject({
        pricePerTerabyteMonth: '600',
        currency: 'usd',
        minimumMegabyteMonths: expect.any(Number),
      });
    });

    it('serves the price from cache instead of asking the provider on every request', async () => {
      await getPricing();
      const before = provider.currentPrice;
      provider.currentPrice = { perTerabyteMonth: '700', currency: 'usd' };
      try {
        const { body } = await getPricing();
        expect(body.pricePerTerabyteMonth).toBe(before.perTerabyteMonth);
      } finally {
        provider.currentPrice = before;
      }
    });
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
          ipConfirmationUrl: null,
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

    it('closes the earlier Stripe page when checkout is started again, so only the newest can be paid', async () => {
      await checkout('DE').expect(201);
      await checkout('DE').expect(201);

      expect(provider.sessions.get('cs_1')!.status).toBe('expired');
      expect(provider.sessions.get('cs_2')!.status).toBe('open');
    });

    it('refuses another checkout while a paid one is still waiting to reach the account', async () => {
      await checkout('DE').expect(201);
      const now = new Date();
      provider.subscriptions.set('sub_unsynced', {
        providerSubscriptionId: 'sub_unsynced',
        providerPriceId: 'price_1',
        providerCustomerId: provider.customers.get('foo')!,
        sub: 'foo',
        route: BillingRoute.ProviderMerchant,
        status: BillingStatus.Active,
        inactiveReason: null,
        paymentFailing: false,
        currency: 'usd',
        startedAt: now,
        currentPeriodStart: now,
        currentPeriodEnd: new Date(now.getTime() + 30 * DAY),
        cancelAt: null,
        endedAt: null,
        billingCountry: null,
      });

      await checkout('DE').expect(409);

      expect(provider.checkouts).toHaveLength(1);
    });

    it('refuses another checkout when the open Stripe page was paid just before it closed', async () => {
      await checkout('DE').expect(201);
      completeCheckoutWhileClosing();

      await checkout('DE').expect(409);

      expect(provider.checkouts).toHaveLength(1);
    });

    it('refuses a card payment when the open Stripe page was paid just before it closed', async () => {
      await checkout('DE').expect(201);
      completeCheckoutWhileClosing();

      await pay({ country: 'US', confirmationToken: 'ctoken_ok' }).expect(409);

      expect([...provider.subscriptions.keys()]).toEqual(['sub_1']);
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

    it('closes an open Stripe page when the user pays with the card form instead', async () => {
      await checkout('DE').expect(201);

      await pay({ country: 'US', confirmationToken: 'ctoken_ok' }).expect(200);

      expect(provider.sessions.get('cs_1')!.status).toBe('expired');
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
    ])('stores %s as the IP address of a browser paying here', async (_, forwarded, ipAddress) => {
      await pay({ country: 'US', confirmationToken: 'ctoken_ok' }).set('X-Forwarded-For', forwarded).expect(200);

      const evidence = await db
        .selectFrom('billingTaxEvidence')
        .selectAll()
        .where('source', '=', BillingEvidenceSource.Customer)
        .executeTakeFirstOrThrow();
      expect(evidence.ipAddress).toBe(ipAddress);
    });

    it('leaves out the IP confirmation link for a browser paying here', async () => {
      const { body } = await checkout('US').expect(201);

      expect(body.payment.ipConfirmationUrl).toBeNull();
    });

    describe('through a connection', () => {
      let session: string;

      const post = (path: string, body: object) =>
        request(app.getHttpServer()).post(`/api/billing/${path}`).set('Cookie', session).send(body);

      const confirmFrom = async (forwarded: string) => {
        const { body } = await post('checkout', { country: 'US' }).expect(201);
        const { pathname, search } = new URL(body.payment.ipConfirmationUrl);

        await request(app.getHttpServer())
          .post(`${pathname}${search}`)
          .set('X-Forwarded-For', forwarded)
          .set('Origin', 'https://immich.example.test')
          .expect('Access-Control-Allow-Origin', '*')
          .expect(204);
      };

      beforeEach(async () => {
        const connection = await testUtils.createConnection(userId, 'immich', 'Immich');
        const { accessToken } = await testUtils.createSession(userId, connection.id);
        session = `yucca-access-token=${accessToken}`;
      });

      it('stores the IP the browser confirmed, not the one of the server that sent the payment', async () => {
        await confirmFrom('198.51.100.4');

        await post('subscription', { country: 'US', confirmationToken: 'ctoken_ok' })
          .set('X-Forwarded-For', '203.0.113.7')
          .expect(200);

        const evidence = await db
          .selectFrom('billingTaxEvidence')
          .selectAll()
          .where('source', '=', BillingEvidenceSource.Customer)
          .executeTakeFirstOrThrow();
        expect(evidence.ipAddress).toBe('198.51.100.4');
      });

      it('refuses to take a payment until the browser confirms its IP address', async () => {
        await post('checkout', { country: 'US' }).expect(201);

        const { body } = await post('subscription', { country: 'US', confirmationToken: 'ctoken_ok' }).expect(422);

        expect(body.message).toBe('We could not confirm your IP address. Reload the page and try again.');
        expect(provider.subscriptions.size).toBe(0);
      });

      it('refuses to take a payment when the IP was confirmed more than an hour ago', async () => {
        await confirmFrom('198.51.100.4');
        await db
          .updateTable('billingCustomers')
          .set({ confirmedIpAt: new Date(Date.now() - 2 * 60 * 60_000) })
          .execute();

        await post('subscription', { country: 'US', confirmationToken: 'ctoken_ok' }).expect(422);

        expect(provider.subscriptions.size).toBe(0);
      });
    });

    it('clears a confirmed IP once it is more than an hour old, and keeps a recent one', async () => {
      const other = await testUtils.createUser('Other', 'other@example.test', 'other');
      await confirmIp(userId);
      await confirmIp(other.user.id);
      await db
        .updateTable('billingCustomers')
        .set({ confirmedIpAt: new Date(Date.now() - 2 * 60 * 60_000) })
        .where('userId', '=', userId)
        .execute();

      await usageJob.clearStaleConfirmedIps();

      const confirmed = await db.selectFrom('billingCustomers').select(['userId', 'confirmedIp']).execute();
      expect(confirmed).toEqual(
        expect.arrayContaining([
          { userId, confirmedIp: null },
          { userId: other.user.id, confirmedIp: '192.0.2.1' },
        ]),
      );
    });

    it('refuses a confirmation link that FUTO Backups did not sign', async () => {
      await request(app.getHttpServer())
        .post('/api/billing/ip-confirmation?token=forged')
        .set('X-Forwarded-For', '192.0.2.9')
        .expect(400);
    });

    it('refuses a card billed in another country before creating a subscription', async () => {
      provider.confirmationTokens.set('ctoken_gb', { country: 'GB', outcome: 'succeeded' });

      const { body } = await pay({ country: 'US', confirmationToken: 'ctoken_gb' }).expect(422);

      expect(body.message).toContain('United Kingdom');
      expect(provider.subscriptions.size).toBe(0);
    });

    it('asks for a billing country when the card has none, before creating a subscription', async () => {
      provider.confirmationTokens.set('ctoken_none', { country: null, outcome: 'succeeded' });

      const { body } = await pay({ country: 'US', confirmationToken: 'ctoken_none' }).expect(422);

      expect(body.message).toContain("card's billing country");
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

      const { body: stillWaiting } = await pay(
        { subscription: 'sub_paid_1' },
        '/api/billing/subscription/confirm',
      ).expect(200);
      expect(stillWaiting).toMatchObject({ status: 'requires_action' });

      provider.completeBankCheck('sub_paid_1');
      const { body: done } = await pay({ subscription: 'sub_paid_1' }, '/api/billing/subscription/confirm').expect(200);
      expect(done).toMatchObject({ status: 'active' });
      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active });
    });

    it('does not count a subscription as paid while its bank check is unfinished', async () => {
      provider.confirmationTokens.set('ctoken_3ds', { country: 'US', outcome: 'requires_action' });
      await pay({ country: 'US', confirmationToken: 'ctoken_3ds' }).expect(200);

      await deliver({ id: 'evt_created', type: 'customer.subscription.created', subscriptionId: 'sub_paid_1' }).expect(
        204,
      );

      expect(await getBilling()).toMatchObject({ status: BillingStatus.New });
    });

    it('lets the user pay again once an unfinished bank check is over 15 minutes old, and cancels it', async () => {
      provider.confirmationTokens.set('ctoken_3ds', { country: 'US', outcome: 'requires_action' });
      provider.now = new Date(Date.now() - 16 * 60_000);
      await pay({ country: 'US', confirmationToken: 'ctoken_3ds' }).expect(200);
      provider.now = undefined;
      await deliver({ id: 'evt_created', type: 'customer.subscription.created', subscriptionId: 'sub_paid_1' }).expect(
        204,
      );

      await pay({ country: 'US', confirmationToken: 'ctoken_ok' }).expect(200);

      expect(provider.subscriptions.get('sub_paid_1')!.endedAt).not.toBeNull();
      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active });
    });

    it('answers more checkouts at once than the database has lock connections while cancelling an old bank check', async () => {
      provider.confirmationTokens.set('ctoken_3ds', { country: 'US', outcome: 'requires_action' });
      provider.now = new Date(Date.now() - 16 * 60_000);
      await pay({ country: 'US', confirmationToken: 'ctoken_3ds' }).expect(200);
      provider.now = undefined;
      await deliver({ id: 'evt_created', type: 'customer.subscription.created', subscriptionId: 'sub_paid_1' }).expect(
        204,
      );

      await Promise.all(Array.from({ length: 12 }, () => checkout('DE').expect(201)));

      expect(provider.subscriptions.get('sub_paid_1')!.endedAt).not.toBeNull();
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
      paidAt: null,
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
      Object.assign(provider.subscriptions.get('sub_1')!, unpaid);
      const outage = jest.spyOn(provider, 'getSubscription').mockRejectedValueOnce(new Error('provider unavailable'));
      await deliver({ id: 'evt_retry', type: 'customer.subscription.created', subscriptionId: 'sub_1' }).expect(500);
      outage.mockRestore();
      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active });

      await deliver({ id: 'evt_retry', type: 'customer.subscription.created', subscriptionId: 'sub_1' }).expect(204);

      expect(await getBilling()).toMatchObject({ status: BillingStatus.Inactive });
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
        paidAt: null,
      };

      provider.invoices.set('in_1', invoice);
      const held = provider.holdNextRead(2);
      const older = deliver({ id: 'evt_created', type: 'invoice.created', invoiceId: 'in_1' }).expect(204).then();
      await held.started;
      const paidAt = new Date(Date.now() - DAY);
      provider.invoices.set('in_1', { ...invoice, status: 'paid', megabyteMonths: 123, total: 77, paidAt });

      let newerSettled = false;
      const newer = deliver({ id: 'evt_paid', type: 'invoice.paid', invoiceId: 'in_1' })
        .expect(204)
        .then()
        .finally(() => (newerSettled = true));
      await waitForLockOrSettlement(() => newerSettled);

      held.release();
      await Promise.all([older, newer]);

      expect(await getBilling()).toEqual(
        expect.objectContaining({ statements: [expect.objectContaining({ status: 'paid', total: 77 })] }),
      );
      expect(await db.selectFrom('billingStatements').select('paidAt').execute()).toEqual([{ paidAt }]);
    });

    it('records every invoice when more arrive at once than the database has lock connections', async () => {
      await subscribe();
      const invoiceIds = Array.from({ length: 12 }, (_, index) => `in_${index + 1}`);

      for (const providerInvoiceId of invoiceIds) {
        provider.invoices.set(providerInvoiceId, {
          providerInvoiceId,
          providerSubscriptionId: 'sub_1',
          status: 'paid',
          periodStart: new Date(Date.now() - 40 * DAY),
          periodEnd: new Date(Date.now() - 10 * DAY),
          subtotal: 0,
          tax: 0,
          total: 0,
          megabyteMonths: 0,
          currency: 'usd',
          documentUrl: null,
          paidAt: null,
        });
      }

      await Promise.all(
        invoiceIds.map((invoiceId) => deliver({ id: `evt_${invoiceId}`, type: 'invoice.paid', invoiceId }).expect(204)),
      );

      const statements = await db.selectFrom('billingStatements').select('providerInvoiceId').execute();
      expect(statements.map(({ providerInvoiceId }) => providerInvoiceId).toSorted()).toEqual(invoiceIds.toSorted());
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
        paidAt: null,
      });

      await deliver({ id: 'evt_paid', type: 'invoice.paid', subscriptionId: 'sub_1', invoiceId: 'in_1' }).expect(204);

      expect(await getBilling()).toEqual(
        expect.objectContaining({
          statements: [
            expect.objectContaining({
              status: 'paid',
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
        paidAt: null,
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

  describe('daily reconciliation', () => {
    it('reports subscription drift and refreshes its local status', async () => {
      await subscribe();
      const remote = provider.subscriptions.get('sub_1')!;
      Object.assign(remote, unpaid);
      const warn = jest.spyOn(app.get(LoggerRepository), 'warn');

      try {
        await usage.runJobs(new Date());

        expect(warn).toHaveBeenCalledWith(expect.stringContaining('Subscription status differs'));
        expect(await getBilling()).toMatchObject({ status: BillingStatus.Inactive });
        expect(remote.status).toBe(BillingStatus.Inactive);
      } finally {
        warn.mockRestore();
      }
    });

    it('leaves a subscription alone when only its dates differ from the provider', async () => {
      await subscribe();
      const cancelAt = new Date(Date.now() + 10 * DAY);
      Object.assign(provider.subscriptions.get('sub_1')!, { cancelAt });

      await usage.runJobs(new Date());

      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active, cancelAt: null });
    });

    it('ends a subscription cancelled at the provider through the same sync as its webhook', async () => {
      await subscribe();
      Object.assign(provider.subscriptions.get('sub_1')!, {
        status: BillingStatus.Inactive,
        inactiveReason: BillingInactiveReason.Cancelled,
        endedAt: new Date(),
      });

      await usage.runJobs(new Date());

      expect(await getBilling()).toMatchObject({
        status: BillingStatus.Inactive,
        inactiveReason: BillingInactiveReason.Cancelled,
      });
    });

    it('leaves a subscription the provider has no record of as it is, and logs an error', async () => {
      await subscribe();
      provider.subscriptions.delete('sub_1');
      const error = jest.spyOn(app.get(LoggerRepository), 'error');

      try {
        await usage.runJobs(new Date());

        expect(error).toHaveBeenCalledWith(expect.stringContaining('has no such subscription'));
        expect(await getBilling()).toMatchObject({ status: BillingStatus.Active });
      } finally {
        error.mockRestore();
      }
    });
  });

  describe('payment time backfill', () => {
    it('fills in the provider payment time of statements paid before it was recorded', async () => {
      await subscribe();
      provider.invoices.set('in_1', paidInvoice('in_1', null));
      await subscriptions.syncStatement('in_1');
      const paidAt = new Date(Date.now() - 2 * DAY);
      provider.invoices.set('in_1', paidInvoice('in_1', paidAt));
      const since = new Date(Date.now() - 30 * DAY);
      const totals = new BillingDashboardRepository(db);

      expect(await totals.getStatementTotals(since)).toEqual([expect.objectContaining({ currency: 'usd', paid: 0 })]);

      await usage.runJobs(new Date());

      expect(await getPaidAt()).toEqual([{ providerInvoiceId: 'in_1', paidAt }]);
      expect(await totals.getStatementTotals(since)).toEqual([expect.objectContaining({ currency: 'usd', paid: 50 })]);
    });

    it('fills in the payment time of a readable paid invoice whose subscription the provider no longer returns', async () => {
      await subscribe();
      provider.invoices.set('in_1', paidInvoice('in_1', null));
      await subscriptions.syncStatement('in_1');
      const paidAt = new Date(Date.now() - 2 * DAY);
      provider.invoices.set('in_1', paidInvoice('in_1', paidAt));
      const getSubscription = jest.spyOn(provider, 'getSubscription').mockResolvedValue(null);

      try {
        await subscriptions.backfillPaidAt();

        expect(await getPaidAt()).toEqual([{ providerInvoiceId: 'in_1', paidAt }]);
        expect(getSubscription).not.toHaveBeenCalled();
      } finally {
        getSubscription.mockRestore();
      }
    });

    it('leaves statements that already have a payment time alone', async () => {
      await subscribe();
      const paidAt = new Date(Date.now() - 2 * DAY);
      provider.invoices.set('in_1', paidInvoice('in_1', paidAt));
      await subscriptions.syncStatement('in_1');
      const getInvoice = jest.spyOn(provider, 'getInvoice');

      try {
        await usage.runJobs(new Date());

        expect(getInvoice).not.toHaveBeenCalled();
        expect(await getPaidAt()).toEqual([{ providerInvoiceId: 'in_1', paidAt }]);
      } finally {
        getInvoice.mockRestore();
      }
    });

    it('backfills the remaining statements when one cannot be read from the provider', async () => {
      await subscribe();
      provider.invoices.set('in_1', paidInvoice('in_1', null));
      provider.invoices.set('in_2', paidInvoice('in_2', null));
      await subscriptions.syncStatement('in_1');
      await subscriptions.syncStatement('in_2');
      const paidAt = new Date(Date.now() - 2 * DAY);
      provider.invoices.delete('in_1');
      provider.invoices.set('in_2', paidInvoice('in_2', paidAt));
      const warn = jest.spyOn(app.get(LoggerRepository), 'warn');

      try {
        await usage.runJobs(new Date());

        expect(warn).toHaveBeenCalledWith(expect.stringContaining('payment time of statement in_1'));
        expect(await getPaidAt()).toEqual([
          { providerInvoiceId: 'in_1', paidAt: null },
          { providerInvoiceId: 'in_2', paidAt },
        ]);
      } finally {
        warn.mockRestore();
      }
    });

    it('reaches later statements on subsequent runs when a full batch cannot be refreshed, and retries the rest', async () => {
      await subscribe();
      for (const id of ['in_1', 'in_2', 'in_3']) {
        provider.invoices.set(id, paidInvoice(id, null));
        await subscriptions.syncStatement(id);
      }
      const syncedAt = await db.selectFrom('billingStatements').select(['providerInvoiceId', 'syncedAt']).execute();
      const paidAt = new Date(Date.now() - 2 * DAY);
      provider.invoices.delete('in_1');
      provider.invoices.set('in_2', { ...paidInvoice('in_2', null), providerSubscriptionId: null });
      provider.invoices.set('in_3', paidInvoice('in_3', paidAt));
      const getInvoice = jest.spyOn(provider, 'getInvoice');

      try {
        await subscriptions.backfillPaidAt(2);

        expect(await getPaidAt()).toEqual([
          { providerInvoiceId: 'in_1', paidAt: null },
          { providerInvoiceId: 'in_2', paidAt: null },
          { providerInvoiceId: 'in_3', paidAt: null },
        ]);

        getInvoice.mockClear();
        await subscriptions.backfillPaidAt(2);

        expect(await getPaidAt()).toEqual([
          { providerInvoiceId: 'in_1', paidAt: null },
          { providerInvoiceId: 'in_2', paidAt: null },
          { providerInvoiceId: 'in_3', paidAt },
        ]);
        expect(getInvoice).toHaveBeenCalledWith('in_1');
        expect(getInvoice).not.toHaveBeenCalledWith('in_2');

        getInvoice.mockClear();
        await subscriptions.backfillPaidAt(2);

        expect(getInvoice).toHaveBeenCalledWith('in_2');
        expect(await db.selectFrom('billingStatements').select(['providerInvoiceId', 'syncedAt']).execute()).toEqual(
          expect.arrayContaining(syncedAt.filter(({ providerInvoiceId }) => providerInvoiceId !== 'in_3')),
        );
      } finally {
        getInvoice.mockRestore();
      }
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

  describe('lifecycle', () => {
    it('keeps a failed payment active through the grace period, then makes it inactive until payment succeeds', async () => {
      await subscribe(pastDue);
      const failing = await getBilling();
      expect(failing).toMatchObject({ status: BillingStatus.Active, paymentFailedAt: expect.any(String) });
      const graceEndsAt = new Date(failing.paymentFailedAt).getTime() + 7 * DAY;

      await usage.runJobs(new Date(graceEndsAt - 1));
      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active });

      await usage.runJobs(new Date(graceEndsAt));
      expect(await getBilling()).toMatchObject({
        status: BillingStatus.Inactive,
        inactiveReason: BillingInactiveReason.PaymentFailed,
      });

      await deliver({ id: 'evt_retry_failed', type: 'invoice.payment_failed', subscriptionId: 'sub_1' }).expect(204);
      expect(await getBilling()).toMatchObject({ status: BillingStatus.Inactive });

      Object.assign(provider.subscriptions.get('sub_1')!, { status: BillingStatus.Active, paymentFailing: false });
      await deliver({ id: 'evt_paid', type: 'invoice.paid', subscriptionId: 'sub_1' }).expect(204);
      expect(await getBilling()).toMatchObject({ status: BillingStatus.Active });
    });

    it('refuses new repositories without a subscription once billing is required', async () => {
      env.BILLING_STARTS_AT = new Date('2026-01-01T00:00:00Z');

      const { body } = await request(app.getHttpServer())
        .post('/api/repository')
        .set('Cookie', cookie)
        .send({ name: 'backup', worm: false })
        .expect(403);

      expect(body.message).toBe('Subscribe on the billing page to start backing up.');
    });

    it('refuses a new repository after a failed payment, even when billing is optional, and links to the fix', async () => {
      await subscribe(unpaid);

      const { body } = await request(app.getHttpServer())
        .post('/api/repository')
        .set('Cookie', cookie)
        .send({ name: 'backup', worm: false })
        .expect(403);

      expect(body.message).toBe(
        `This account is inactive because a payment failed. Update your payment details at ${env.BILLING_RETURN_URL} to resume backups and restores.`,
      );
    });

    it('refuses restic URLs, so backups and restores, after a failed payment until payment succeeds', async () => {
      await subscribe(unpaid);
      const repository = await testUtils.createRepository(userId);
      const resticUrl = () =>
        request(app.getHttpServer()).post(`/api/repository/${repository.id}/restic`).set('Cookie', cookie);

      await resticUrl().expect(403);

      Object.assign(provider.subscriptions.get('sub_1')!, {
        status: BillingStatus.Active,
        inactiveReason: null,
        paymentFailing: false,
      });

      await deliver({ id: 'evt_paid', type: 'invoice.paid', subscriptionId: 'sub_1' }).expect(204);
      await resticUrl().expect(201);
    });

    describe('for a family member', () => {
      let memberId: string;
      let memberCookie: string;

      const createRepository = () =>
        request(app.getHttpServer())
          .post('/api/repository')
          .set('Cookie', memberCookie)
          .send({ name: 'backup', worm: false });

      beforeEach(async () => {
        const { user, session } = await testUtils.createUser('Member', 'member@example.com', 'member');
        memberId = user.id;
        memberCookie = `yucca-access-token=${session.accessToken}`;
        await testUtils.setFeatureOverride(memberId, 'billing', true);
        await testUtils.joinFamily(memberId, userId);
      });

      it("allows backups on the owner's subscription", async () => {
        env.BILLING_STARTS_AT = new Date('2026-01-01T00:00:00Z');
        await subscribe();

        await createRepository().expect(201);
      });

      it('refuses backups until the owner subscribes, and says who must', async () => {
        env.BILLING_STARTS_AT = new Date('2026-01-01T00:00:00Z');

        const { body } = await createRepository().expect(403);

        expect(body.message).toBe("Ask your family's owner to subscribe on the billing page to start backing up.");
      });

      it("refuses restic URLs after the owner's payment failed, and says who must fix it", async () => {
        await subscribe(unpaid);
        const repository = await testUtils.createRepository(memberId);

        const { body } = await request(app.getHttpServer())
          .post(`/api/repository/${repository.id}/restic`)
          .set('Cookie', memberCookie)
          .expect(403);

        expect(body.message).toBe(
          "Your family's account is inactive because a payment failed. Ask your family's owner to update their payment details to resume backups and restores.",
        );
      });

      it('keeps a member who leaves covered until 00:00 UTC, then refuses backups', async () => {
        env.BILLING_STARTS_AT = new Date('2026-01-01T00:00:00Z');
        await subscribe();
        await request(app.getHttpServer()).post('/api/family/leave').set('Cookie', memberCookie).expect(204);

        await createRepository().expect(201);
        const { body: billing } = await request(app.getHttpServer())
          .get('/api/billing')
          .set('Cookie', memberCookie)
          .expect(200);
        expect(billing.coveredUntil).toBe(startOfUtcDay(addUtcDays(toUtcDay(new Date()), 1)).toISOString());

        await db
          .updateTable('billingAccountMemberHistory')
          .set({ leftAt: new Date(startOfUtcDay(toUtcDay(new Date())).getTime() - 1) })
          .where('userId', '=', memberId)
          .where('leftAt', 'is not', null)
          .execute();
        await createRepository().expect(403);
      });

      it("stops following the owner's status after leaving", async () => {
        await subscribe(unpaid);
        await createRepository().expect(403);

        await request(app.getHttpServer()).post('/api/family/leave').set('Cookie', memberCookie).expect(204);

        await createRepository().expect(201);
      });
    });

    it('allows backups without a subscription before billing starts', async () => {
      env.BILLING_STARTS_AT = startOfUtcDay(addUtcDays(toUtcDay(new Date()), 1));

      await createOwnRepository().expect(201);
    });

    it('refuses backups without a subscription once billing has started', async () => {
      env.BILLING_STARTS_AT = startOfUtcDay(toUtcDay(new Date()));

      await createOwnRepository().expect(403);
    });

    it('allows backups without a subscription for users without the billing flag', async () => {
      env.BILLING_STARTS_AT = startOfUtcDay(addUtcDays(toUtcDay(new Date()), 1));
      await testUtils.setFeatureOverride(userId, 'billing', false);

      await createOwnRepository().expect(201);
    });

    it('allows backups with a subscription before billing starts', async () => {
      env.BILLING_STARTS_AT = startOfUtcDay(addUtcDays(toUtcDay(new Date()), 1));
      await subscribe();

      await createOwnRepository().expect(201);
    });

    it('allows backups without a subscription when the deployment has no billing start date', async () => {
      await createOwnRepository().expect(201);
    });

    it('reports when billing starts', async () => {
      env.BILLING_STARTS_AT = new Date('2026-06-01T00:00:00Z');

      expect(await getBilling()).toMatchObject({ required: true, startsAt: '2026-06-01T00:00:00.000Z' });
    });

    it('reports billing as not started before its start date', async () => {
      env.BILLING_STARTS_AT = startOfUtcDay(addUtcDays(toUtcDay(new Date()), 1));

      expect(await getBilling()).toMatchObject({ required: false, started: false });
    });

    it('reports billing as started once its start date has passed', async () => {
      env.BILLING_STARTS_AT = startOfUtcDay(addUtcDays(toUtcDay(new Date()), -1));

      expect(await getBilling()).toMatchObject({ started: true });
    });

    it('reports the price new subscriptions pay, the minimum charge and the minimum usage', async () => {
      const perTerabyteMonth = '1337';
      const minimumCharge = 4200;
      const minimumMegabyteMonths = 125_952;
      provider.currentPrice = { perTerabyteMonth, currency: 'usd' };
      env.BILLING_MINIMUM_CHARGE = minimumCharge;
      env.BILLING_MINIMUM_MEGABYTE_MONTHS = minimumMegabyteMonths;

      expect(await getBilling()).toMatchObject({
        pricePerTerabyteMonth: perTerabyteMonth,
        currency: 'usd',
        minimumCharge,
        minimumMegabyteMonths,
      });
    });

    it('reports the price the subscription is on, not the one new subscriptions pay', async () => {
      provider.currentPrice = { perTerabyteMonth: '1337', currency: 'usd' };
      provider.prices.set('price_early_bird', String(512 / MB_PER_TB));
      await subscribe({ providerPriceId: 'price_early_bird' });

      expect(await getBilling()).toMatchObject({ pricePerTerabyteMonth: '512', currency: 'usd' });
    });

    it('reports the price new subscriptions pay once the subscription has ended', async () => {
      provider.currentPrice = { perTerabyteMonth: '1337', currency: 'usd' };
      provider.prices.set('price_early_bird', String(512 / MB_PER_TB));
      await subscribe({
        providerPriceId: 'price_early_bird',
        status: BillingStatus.Inactive,
        inactiveReason: BillingInactiveReason.Cancelled,
        endedAt: new Date(Date.now() - DAY),
      });

      expect(await getBilling()).toMatchObject({ pricePerTerabyteMonth: '1337' });
    });

    it('reports no price when the deployment takes no payments', async () => {
      provider.enabled = false;

      expect(await getBilling()).toMatchObject({ pricePerTerabyteMonth: null, currency: null, minimumCharge: null });
    });

    it('still shows billing without a price when the price cannot be read', async () => {
      env.BILLING_STARTS_AT = new Date('2026-06-01T00:00:00Z');
      provider.failCurrentPrice = true;

      expect(await getBilling()).toMatchObject({
        startsAt: '2026-06-01T00:00:00.000Z',
        pricePerTerabyteMonth: null,
        currency: null,
        minimumCharge: null,
      });
    });
  });

  describe('usage', () => {
    describe('minimum billing', () => {
      it('charges at least the minimum for a period', async () => {
        env.BILLING_MINIMUM_MEGABYTE_MONTHS = 100;

        expect(await reportOneDay()).toEqual([100]);
      });

      it('charges usage above the minimum as it is', async () => {
        env.BILLING_MINIMUM_MEGABYTE_MONTHS = 10;

        expect(await reportOneDay()).toEqual([33]);
      });

      it('charges the minimum usage as the usage its own charge buys', async () => {
        env.BILLING_MINIMUM_MEGABYTE_MONTHS = 100;
        env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = 3;

        expect(await reportOneDay()).toEqual([5000]);
        expect(await getBilling()).toMatchObject({ estimate: { megabyteMonths: 100, amount: 3 } });
      });

      it('charges usage above the minimum at the price on top of the minimum usage charge', async () => {
        env.BILLING_MINIMUM_MEGABYTE_MONTHS = 10;
        env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = 3;

        expect(await reportOneDay()).toEqual([5023]);
      });

      it('reports nothing while the amount owed is below the minimum charge', async () => {
        env.BILLING_MINIMUM_CHARGE = 1_000_000;

        expect(await reportOneDay()).toEqual([0]);
      });

      it('charges the amount owed below the minimum charge when the subscription is ending', async () => {
        env.BILLING_MINIMUM_CHARGE = 1_000_000;

        expect(await reportOneDay({ cancelAt: new Date(Date.now() + 10 * DAY) })).toEqual([33]);
      });

      const endWithFinalInvoice = async (endedAt: Date) => {
        const subscription = provider.subscriptions.get('sub_1')!;
        Object.assign(subscription, {
          status: BillingStatus.Inactive,
          inactiveReason: BillingInactiveReason.Cancelled,
          currentPeriodEnd: endedAt,
          cancelAt: endedAt,
          endedAt,
        });
        provider.invoices.set('in_final', {
          providerInvoiceId: 'in_final',
          providerSubscriptionId: 'sub_1',
          status: 'draft',
          periodStart: subscription.currentPeriodStart,
          periodEnd: endedAt,
          subtotal: 0,
          tax: 0,
          total: 0,
          megabyteMonths: 0,
          currency: 'usd',
          documentUrl: null,
          paidAt: null,
        });

        await deliver({
          id: 'evt_final',
          type: 'invoice.created',
          subscriptionId: 'sub_1',
          invoiceId: 'in_final',
        }).expect(204);

        return provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths);
      };

      it('charges usage held back below the minimum charge on the final invoice of a cancelled subscription', async () => {
        env.BILLING_MINIMUM_CHARGE = 1_000_000;
        expect(await reportOneDay()).toEqual([0]);
        const endedAt = new Date(startOfUtcDay(toUtcDay(new Date())).getTime() + 3_600_000);

        expect(await endWithFinalInvoice(endedAt)).toEqual([0, 33]);
        expect(provider.meterEvents.at(-1)?.timestamp).toEqual(new Date(endedAt.getTime() - 1000));
      });

      it('charges held-back minimum usage at its own charge on the final invoice', async () => {
        env.BILLING_MINIMUM_CHARGE = 1_000_000;
        env.BILLING_MINIMUM_MEGABYTE_MONTHS = 100;
        env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = 3;
        expect(await reportOneDay()).toEqual([0]);

        expect(await endWithFinalInvoice(new Date(startOfUtcDay(toUtcDay(new Date())).getTime() + 3_600_000))).toEqual([
          0, 5000,
        ]);
      });

      it('waits for the last day to be recorded before charging held-back usage on the final invoice', async () => {
        env.BILLING_MINIMUM_CHARGE = 1_000_000;
        expect(await reportOneDay()).toEqual([0]);
        const today = toUtcDay(new Date());

        expect(await endWithFinalInvoice(new Date(startOfUtcDay(today).getTime() + 13 * 3_600_000))).toEqual([0]);

        await recordMeter(addUtcDays(today, 1), 1000 * MB, 10);
        await usage.runJobs(new Date(startOfUtcDay(addUtcDays(today, 1)).getTime() + 3_600_000));

        expect(provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths)).toEqual([0, 66]);
      });

      it('shows the final invoice of a cancelled subscription as charged below the minimum charge', async () => {
        provider.prices.set('price_1', '1');
        env.BILLING_MINIMUM_CHARGE = 1_000_000;
        await reportOneDay();

        await endWithFinalInvoice(new Date(startOfUtcDay(toUtcDay(new Date())).getTime() + 3_600_000));

        expect(await getBilling()).toMatchObject({
          statements: [{ status: 'draft', megabyteMonths: 33, carriedForward: false, total: 33 }],
        });
      });

      it.each([
        { when: 'into the next period', cancelAt: null },
        { when: 'into the last period of a cancelled subscription, once', cancelAt: new Date(Date.now() + 10 * DAY) },
      ])('carries usage from a period below the minimum charge $when', async ({ cancelAt }) => {
        provider.prices.set('price_1', '1');
        env.BILLING_MINIMUM_CHARGE = 90;
        const today = toUtcDay(new Date());
        const renewal = new Date(startOfUtcDay(addUtcDays(today, -2)).getTime() + 18 * 3_600_000);
        await subscribe({ startedAt: startOfUtcDay(addUtcDays(today, -3)), currentPeriodStart: renewal, cancelAt });
        provider.invoices.set('in_1', {
          providerInvoiceId: 'in_1',
          providerSubscriptionId: 'sub_1',
          status: 'paid',
          periodStart: new Date(renewal.getTime() - 30 * DAY),
          periodEnd: renewal,
          subtotal: 0,
          tax: 0,
          total: 0,
          megabyteMonths: 0,
          currency: 'usd',
          documentUrl: null,
          paidAt: null,
        });

        await deliver({
          id: 'evt_created',
          type: 'invoice.created',
          subscriptionId: 'sub_1',
          invoiceId: 'in_1',
        }).expect(204);

        await testUtils.createRepository(userId);
        for (const offset of [-3, -2, -1, 0]) {
          await recordMeter(addUtcDays(today, offset), 1000 * MB, 10);
        }

        await usage.runJobs(new Date());

        expect(provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths)).toEqual([0, 99]);
        expect(await getBilling()).toMatchObject({
          estimate: { megabyteMonths: 33, carriedOverMegabyteMonths: 66, amount: 99 },
        });
      });

      it('does not carry usage from a period below the minimum charge whose invoice charged it', async () => {
        provider.prices.set('price_1', '1');
        env.BILLING_MINIMUM_CHARGE = 90;
        const today = toUtcDay(new Date());
        const renewal = new Date(startOfUtcDay(addUtcDays(today, -2)).getTime() + 18 * 3_600_000);
        await subscribe({ startedAt: startOfUtcDay(addUtcDays(today, -3)), currentPeriodStart: renewal });
        provider.invoices.set('in_1', {
          providerInvoiceId: 'in_1',
          providerSubscriptionId: 'sub_1',
          status: 'paid',
          periodStart: new Date(renewal.getTime() - 30 * DAY),
          periodEnd: renewal,
          subtotal: 66,
          tax: 0,
          total: 66,
          megabyteMonths: 66,
          currency: 'usd',
          documentUrl: null,
          paidAt: null,
        });

        await deliver({
          id: 'evt_created',
          type: 'invoice.created',
          subscriptionId: 'sub_1',
          invoiceId: 'in_1',
        }).expect(204);

        await testUtils.createRepository(userId);
        for (const offset of [-3, -2, -1, 0]) {
          await recordMeter(addUtcDays(today, offset), 1000 * MB, 10);
        }

        await usage.runJobs(new Date());

        expect(provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths)).toEqual([0, 0]);
        expect(await getBilling()).toMatchObject({
          estimate: { megabyteMonths: 33, carriedOverMegabyteMonths: 0, amount: 33 },
        });
      });

      it('prices carried-over usage before the new period has a usage record', async () => {
        provider.prices.set('price_1', '1');
        env.BILLING_MINIMUM_CHARGE = 90;
        const today = toUtcDay(new Date());
        const renewal = new Date(startOfUtcDay(today).getTime() - 6 * 3_600_000);
        await subscribe({ startedAt: startOfUtcDay(addUtcDays(today, -3)), currentPeriodStart: renewal });
        provider.invoices.set('in_1', {
          providerInvoiceId: 'in_1',
          providerSubscriptionId: 'sub_1',
          status: 'paid',
          periodStart: new Date(renewal.getTime() - 30 * DAY),
          periodEnd: renewal,
          subtotal: 0,
          tax: 0,
          total: 0,
          megabyteMonths: 0,
          currency: 'usd',
          documentUrl: null,
          paidAt: null,
        });

        await deliver({
          id: 'evt_created',
          type: 'invoice.created',
          subscriptionId: 'sub_1',
          invoiceId: 'in_1',
        }).expect(204);

        await testUtils.createRepository(userId);
        for (const offset of [-2, -1]) {
          await recordMeter(addUtcDays(today, offset), 1000 * MB, 10);
        }

        await usage.runJobs(new Date());

        expect(await getBilling()).toMatchObject({
          estimate: { megabyteMonths: 0, carriedOverMegabyteMonths: 33, amount: 33 },
        });
      });

      it('carries two periods into a third that is charged, then carries the fourth into the fifth', async () => {
        provider.prices.set('price_1', '1');
        env.BILLING_MINIMUM_CHARGE = 150;
        const today = toUtcDay(new Date());
        const renewals = [-10, -8, -6, -4, -2].map(
          (offset) => new Date(startOfUtcDay(addUtcDays(today, offset)).getTime() + 18 * 3_600_000),
        );
        await subscribe({ startedAt: renewals[0], currentPeriodStart: renewals[4] });

        for (const [index, total] of [0, 0, 198, 0].entries()) {
          const invoiceId = `in_${index + 1}`;
          provider.invoices.set(invoiceId, {
            providerInvoiceId: invoiceId,
            providerSubscriptionId: 'sub_1',
            status: 'paid',
            periodStart: renewals[index],
            periodEnd: renewals[index + 1],
            subtotal: total,
            tax: 0,
            total,
            megabyteMonths: 0,
            currency: 'usd',
            documentUrl: null,
            paidAt: null,
          });
          await deliver({ id: `evt_${invoiceId}`, type: 'invoice.paid', subscriptionId: 'sub_1', invoiceId }).expect(
            204,
          );
        }

        await testUtils.createRepository(userId);
        for (let offset = -10; offset <= 0; offset++) {
          await recordMeter(addUtcDays(today, offset), 1000 * MB, 10);
        }

        await usage.runJobs(new Date());

        expect(await getBilling()).toMatchObject({
          estimate: { megabyteMonths: 33, carriedOverMegabyteMonths: 66, amount: 99 },
          statements: [
            { megabyteMonths: 66, carriedOverMegabyteMonths: 0, carriedForward: true, total: 0 },
            { megabyteMonths: 66, carriedOverMegabyteMonths: 132, carriedForward: false, total: 198 },
            { megabyteMonths: 66, carriedOverMegabyteMonths: 0, carriedForward: true, total: 0 },
            { megabyteMonths: 66, carriedOverMegabyteMonths: 0, carriedForward: true, total: 0 },
          ],
        });
      });

      const reportThreePeriods = async ({
        statements,
        quietDays = [],
      }: {
        statements: { status: string; total: number }[];
        quietDays?: number[];
      }) => {
        provider.prices.set('price_1', '1');
        const today = toUtcDay(new Date());
        const renewals = [-6, -4, -2].map(
          (offset) => new Date(startOfUtcDay(addUtcDays(today, offset)).getTime() + 18 * 3_600_000),
        );
        await subscribe({ startedAt: renewals[0], currentPeriodStart: renewals[2] });

        for (const [index, { status, total }] of statements.entries()) {
          const invoiceId = `in_${index + 1}`;
          provider.invoices.set(invoiceId, {
            providerInvoiceId: invoiceId,
            providerSubscriptionId: 'sub_1',
            status,
            periodStart: renewals[index],
            periodEnd: renewals[index + 1],
            subtotal: total,
            tax: 0,
            total,
            megabyteMonths: 0,
            currency: 'usd',
            documentUrl: null,
            paidAt: null,
          });
          await deliver({ id: `evt_${invoiceId}`, type: 'invoice.created', subscriptionId: 'sub_1', invoiceId }).expect(
            204,
          );
        }

        await testUtils.createRepository(userId);
        for (let offset = -6; offset <= 0; offset++) {
          if (!quietDays.includes(offset)) {
            await recordMeter(addUtcDays(today, offset), 1000 * MB, 10);
          }
        }

        await usage.runJobs(new Date());

        return provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths);
      };

      const unchargedPeriods = [
        { status: 'paid', total: 0 },
        { status: 'paid', total: 0 },
      ];

      it('charges a balance below the minimum charge in the third period it has accrued in', async () => {
        env.BILLING_MINIMUM_CHARGE = 1_000_000;

        expect(await reportThreePeriods({ statements: unchargedPeriods })).toEqual([0, 0, 165]);
        expect(await getBilling()).toMatchObject({
          estimate: { megabyteMonths: 33, carriedOverMegabyteMonths: 132, amount: 165 },
        });
      });

      it.each([
        { maxCarriedPeriods: 0, reported: [66, 132, 165] },
        { maxCarriedPeriods: 1, reported: [0, 132, 165] },
        { maxCarriedPeriods: 3, reported: [0, 0, 0] },
      ])(
        'charges a balance below the minimum charge after $maxCarriedPeriods carried periods',
        async ({ maxCarriedPeriods, reported }) => {
          env.BILLING_MINIMUM_CHARGE = 1_000_000;
          env.BILLING_MAX_CARRIED_PERIODS = maxCarriedPeriods;

          expect(await reportThreePeriods({ statements: unchargedPeriods })).toEqual(reported);
        },
      );

      it('charges a balance once it reaches the minimum charge before its third period', async () => {
        env.BILLING_MINIMUM_CHARGE = 130;

        expect(await reportThreePeriods({ statements: unchargedPeriods })).toEqual([0, 132, 165]);
      });

      it('ages a carried balance through a period without usage', async () => {
        env.BILLING_MINIMUM_CHARGE = 1_000_000;

        expect(await reportThreePeriods({ statements: unchargedPeriods, quietDays: [-3, -2] })).toEqual([0, 0, 99]);
        expect(await getBilling()).toMatchObject({
          estimate: { megabyteMonths: 33, carriedOverMegabyteMonths: 66, amount: 99 },
        });
      });

      it('does not age periods without any usage before the balance starts', async () => {
        env.BILLING_MINIMUM_CHARGE = 1_000_000;

        expect(await reportThreePeriods({ statements: unchargedPeriods, quietDays: [-6, -5, -4, -3, -2] })).toEqual([
          0, 0, 0,
        ]);
      });

      it('starts counting carried periods again after an invoice charged the balance', async () => {
        env.BILLING_MINIMUM_CHARGE = 1_000_000;
        env.BILLING_MAX_CARRIED_PERIODS = 1;

        expect(
          await reportThreePeriods({
            statements: [
              { status: 'paid', total: 0 },
              { status: 'paid', total: 132 },
            ],
          }),
        ).toEqual([0, 132, 0]);
        expect(await getBilling()).toMatchObject({
          estimate: { megabyteMonths: 33, carriedOverMegabyteMonths: 0, amount: 33 },
        });
      });

      it('shows a draft statement as charged once its balance has been carried the most periods', async () => {
        env.BILLING_MINIMUM_CHARGE = 1_000_000;
        env.BILLING_MAX_CARRIED_PERIODS = 1;

        expect(
          await reportThreePeriods({
            statements: [
              { status: 'paid', total: 0 },
              { status: 'draft', total: 0 },
            ],
          }),
        ).toEqual([0, 132, 0]);
        expect(await getBilling()).toMatchObject({
          estimate: { megabyteMonths: 33, carriedOverMegabyteMonths: 0, amount: 33 },
          statements: [
            { status: 'draft', megabyteMonths: 66, carriedOverMegabyteMonths: 66, carriedForward: false, total: 132 },
            { status: 'paid', megabyteMonths: 66, carriedOverMegabyteMonths: 0, carriedForward: true, total: 0 },
          ],
        });
      });

      it('reads usage a number of times that grows linearly with the statements shown', async () => {
        await subscribe();
        const statements = 12;

        for (let index = 0; index < statements; index++) {
          const invoiceId = `in_${index + 1}`;
          provider.invoices.set(invoiceId, {
            providerInvoiceId: invoiceId,
            providerSubscriptionId: 'sub_1',
            status: 'paid',
            periodStart: new Date(Date.now() - (statements - index + 1) * 30 * DAY),
            periodEnd: new Date(Date.now() - (statements - index) * 30 * DAY),
            subtotal: 0,
            tax: 0,
            total: 0,
            megabyteMonths: 0,
            currency: 'usd',
            documentUrl: null,
            paidAt: null,
          });
          await deliver({ id: `evt_${invoiceId}`, type: 'invoice.paid', subscriptionId: 'sub_1', invoiceId }).expect(
            204,
          );
        }

        const reads = jest.spyOn(app.get(BillingUsageRepository), 'getUsageRecords');
        await getBilling();

        expect(reads.mock.calls.length).toBeLessThanOrEqual(2 * statements + 1);
      });
    });

    it('runs the daily job at 01:00 UTC', () => {
      const runs = [...workerApp.get(SchedulerRegistry).getCronJobs().values()].map((job) => ({
        zone: job.nextDate().zoneName,
        time: job.nextDate().toFormat('HH:mm'),
      }));

      expect(runs).toContainEqual({ zone: 'UTC', time: '01:00' });
    });

    it('leaves the daily job out of the customer API', () => {
      const runs = [...app.get(SchedulerRegistry).getCronJobs().values()].map((job) => ({
        zone: job.nextDate().zoneName,
        time: job.nextDate().toFormat('HH:mm'),
      }));

      expect(runs).not.toContainEqual({ zone: 'UTC', time: '01:00' });
    });

    it('skips a daily invocation while another holds the billing job lock', async () => {
      const started = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const runJobs = jest.spyOn(workerUsage, 'runJobs').mockImplementationOnce(async () => {
        started.resolve();
        await finish.promise;
      });

      const first = usageJob.runDailyJobs();
      await Promise.race([started.promise, first]);
      let settled = false;
      const second = usageJob.runDailyJobs().finally(() => {
        settled = true;
      });

      try {
        await waitForLockOrSettlement(() => settled);
        expect(settled).toBe(true);
        expect(runJobs).toHaveBeenCalledTimes(1);
      } finally {
        finish.resolve();
        await Promise.all([first, second]);
        runJobs.mockRestore();
      }
    });

    it('releases the billing job lock when the job fails', async () => {
      const runJobs = jest.spyOn(workerUsage, 'runJobs').mockRejectedValueOnce(new Error('Billing job failed'));

      try {
        await expect(usageJob.runDailyJobs()).rejects.toThrow('Billing job failed');
        const { rows } = await sql<{
          acquired: boolean;
        }>`SELECT pg_try_advisory_xact_lock(${DatabaseLock.BillingJobs}) AS acquired`.execute(db);

        expect(rows[0].acquired).toBe(true);
      } finally {
        runJobs.mockRestore();
      }
    });

    it('records each day after subscribing once and reports the period’s total under the latest day’s key', async () => {
      await subscribe({ startedAt: startOfUtcDay(addUtcDays(toUtcDay(new Date()), -2)) });
      await testUtils.createRepository(userId);
      const today = toUtcDay(new Date());
      const yesterday = addUtcDays(today, -1);
      await recordMeter(addUtcDays(today, -2), 1000 * MB, 10);
      await recordMeter(yesterday, 2000 * MB, 10);
      await recordMeter(today, 2000 * MB, 10);

      await usage.runJobs(new Date());
      await usage.runJobs(new Date());

      const records = await db.selectFrom('billingUsageRecords').selectAll().orderBy('day').execute();
      expect(
        records.map(({ day, megabyteMonths }) => ({ day: toUtcDay(day), megabyteMonths: Number(megabyteMonths) })),
      ).toEqual([
        { day: addUtcDays(today, -2), megabyteMonths: 33 },
        { day: yesterday, megabyteMonths: 66 },
      ]);

      expect(provider.meterEvents.map(({ key, megabyteMonths }) => ({ key, megabyteMonths }))).toEqual([
        { key: `${records[1].billingSubscriptionId}:${yesterday}`, megabyteMonths: 99 },
      ]);

      expect(records.every((record) => record.reportedAt)).toBe(true);
      expect(await getBilling()).toEqual(
        expect.objectContaining({
          estimate: { megabyteMonths: 99, carriedOverMegabyteMonths: 0, amount: 0, currency: 'usd' },
        }),
      );
    });

    it('estimates each subscriber at their own price, and the new price once the provider changes it', async () => {
      const today = toUtcDay(new Date());
      const yesterday = addUtcDays(today, -1);
      provider.prices.set('price_early_bird', '0.5').set('price_new', '2');
      await subscribe({ startedAt: startOfUtcDay(addUtcDays(today, -2)), providerPriceId: 'price_early_bird' });
      await testUtils.createRepository(userId);
      await recordMeter(addUtcDays(today, -2), 1000 * MB, 10);
      await recordMeter(yesterday, 1000 * MB, 10);

      await usage.runJobs(startOfUtcDay(yesterday));
      expect(await getBilling()).toMatchObject({ estimate: { megabyteMonths: 33, amount: 17 } });

      await recordMeter(today, 1000 * MB, 10);
      provider.subscriptions.get('sub_1')!.providerPriceId = 'price_new';
      await deliver({ id: 'evt_price', type: 'customer.subscription.updated', subscriptionId: 'sub_1' }).expect(204);
      await usage.runJobs(new Date());

      expect(await getBilling()).toMatchObject({ estimate: { megabyteMonths: 66, amount: 132 } });
    });

    it('previews a finished period from our usage records until the provider finalizes its invoice', async () => {
      const today = toUtcDay(new Date());
      const renewal = startOfUtcDay(addUtcDays(today, -1));
      provider.prices.set('price_1', '0.5');
      await subscribe({ startedAt: startOfUtcDay(addUtcDays(today, -3)), currentPeriodStart: renewal });
      const invoice = {
        providerInvoiceId: 'in_1',
        providerSubscriptionId: 'sub_1',
        status: 'draft',
        periodStart: new Date(renewal.getTime() - 30 * DAY),
        periodEnd: renewal,
        subtotal: 1,
        tax: 0,
        total: 1,
        megabyteMonths: 2,
        currency: 'usd',
        documentUrl: null,
        paidAt: null,
      };

      provider.invoices.set('in_1', invoice);
      await deliver({ id: 'evt_created', type: 'invoice.created', invoiceId: 'in_1' }).expect(204);
      await testUtils.createRepository(userId);
      for (const offset of [-3, -2, -1, 0]) {
        await recordMeter(addUtcDays(today, offset), 1000 * MB, 10);
      }

      await usage.runJobs(new Date());

      expect(await getBilling()).toMatchObject({
        statements: [{ status: 'draft', megabyteMonths: 66, subtotal: 33, tax: 0, total: 33 }],
        estimate: { megabyteMonths: 33, amount: 17 },
      });

      provider.invoices.set('in_1', {
        ...invoice,
        status: 'paid',
        megabyteMonths: 66,
        subtotal: 33,
        tax: 7,
        total: 40,
      });

      await deliver({ id: 'evt_paid', type: 'invoice.paid', invoiceId: 'in_1' }).expect(204);

      expect(await getBilling()).toMatchObject({ statements: [{ status: 'paid', megabyteMonths: 66, total: 40 }] });
    });

    it('records the missed days once a price that could not be read can be', async () => {
      const today = toUtcDay(new Date());
      const yesterday = addUtcDays(today, -1);
      await subscribe({ startedAt: startOfUtcDay(yesterday), providerPriceId: 'price_unreadable' });
      await testUtils.createRepository(userId);
      await recordMeter(yesterday, 1000 * MB, 10);
      await recordMeter(today, 1000 * MB, 10);

      await usage.runJobs(new Date());
      expect(await getUsageRecords()).toEqual([]);

      provider.prices.set('price_unreadable', '0.0006');
      await usage.runJobs(new Date());
      expect(await getUsageRecords()).toEqual([{ day: yesterday, megabyteMonths: 33 }]);
    });

    it('records no usage before billing starts', async () => {
      const today = toUtcDay(new Date());
      await subscribe({ startedAt: startOfUtcDay(addUtcDays(today, -3)) });
      env.BILLING_STARTS_AT = startOfUtcDay(addUtcDays(today, -1));
      await testUtils.createRepository(userId);
      for (const offset of [-3, -2, -1, 0]) {
        await recordMeter(addUtcDays(today, offset), 1000 * MB, 10);
      }

      await usage.runJobs(new Date());

      expect(await getUsageRecords()).toEqual([{ day: addUtcDays(today, -1), megabyteMonths: 33 }]);
    });

    it('still bills a day’s storage after the repository holding it is deleted', async () => {
      const today = toUtcDay(new Date());
      const yesterday = addUtcDays(today, -1);
      await subscribe({ startedAt: startOfUtcDay(yesterday) });
      const repository = await testUtils.createRepository(userId);
      const other = await testUtils.createRepository(userId, 'Other');
      await recordMeterAt(repository.id, new Date(startOfUtcDay(yesterday).getTime() + DAY / 2), 1000 * MB, 10);
      await recordMeterAt(other.id, new Date(startOfUtcDay(today).getTime() + DAY / 2), 0, 0);
      await db.deleteFrom('repositories').where('id', '=', repository.id).execute();

      await usage.runJobs(new Date());

      expect(await getUsageRecords()).toEqual([{ day: yesterday, megabyteMonths: 33 }]);
    });

    describe('for a family', () => {
      const today = toUtcDay(new Date());
      const yesterday = addUtcDays(today, -1);
      const longAgo = new Date('2026-01-01');
      const at = (day: string, hour: number) => new Date(startOfUtcDay(day).getTime() + hour * 3_600_000);
      let otherId: string;
      let memberId: string;
      let memberCookie: string;

      const store = async (id: string, readings: [Date, number][]) => {
        const repository = await testUtils.createRepository(id);

        for (const [timestamp, megabytes] of readings) {
          await recordMeterAt(repository.id, timestamp, megabytes * MB, 10);
        }
      };

      const subscribeDirectly = async (id: string, startedAt: Date) => {
        const customer = await db
          .insertInto('billingCustomers')
          .values({ userId: id, provider: BillingProviderName.Fake, providerCustomerId: `cus_${id}` })
          .returning('id')
          .executeTakeFirstOrThrow();
        await db
          .insertInto('billingSubscriptions')
          .values({
            billingCustomerId: customer.id,
            provider: BillingProviderName.Fake,
            providerSubscriptionId: `sub_${id}`,
            providerPriceId: 'price_1',
            route: BillingRoute.ProviderMerchant,
            status: BillingStatus.Active,
            currency: 'usd',
            startedAt,
            currentPeriodStart: startedAt,
            currentPeriodEnd: at(today, 24 * 20),
            syncedAt: new Date(),
          })
          .execute();
      };

      const billedTo = async (id: string, day = yesterday) => {
        const record = await db
          .selectFrom('billingUsageRecords')
          .innerJoin('billingSubscriptions', 'billingSubscriptions.id', 'billingUsageRecords.billingSubscriptionId')
          .innerJoin('billingCustomers', 'billingCustomers.id', 'billingSubscriptions.billingCustomerId')
          .select('billingUsageRecords.megabyteMonths')
          .where('billingCustomers.userId', '=', id)
          .where('billingUsageRecords.day', '=', startOfUtcDay(day))
          .executeTakeFirst();

        return record ? Number(record.megabyteMonths) : undefined;
      };

      beforeEach(async () => {
        const other = await testUtils.createUser('Other', 'other@example.com', 'other');
        const member = await testUtils.createUser('Member', 'member@example.com', 'member');
        otherId = other.user.id;
        memberId = member.user.id;
        memberCookie = `yucca-access-token=${member.session.accessToken}`;
        await testUtils.setFeatureOverride(memberId, 'billing', true);
        await subscribeDirectly(userId, at(yesterday, 0));
      });

      it('counts the active backups the owner is charged for, and none for a member', async () => {
        await testUtils.createRepository(userId);
        await testUtils.createRepository(memberId, 'photos');
        await testUtils.createRepository(memberId, 'documents');
        await testUtils.createRepository(otherId);
        expect(await getBilling()).toMatchObject({ activeBackups: 1 });

        await testUtils.joinFamily(memberId, userId);

        expect(await getBilling()).toMatchObject({ activeBackups: 3 });
        const member = await request(app.getHttpServer()).get('/api/billing').set('Cookie', memberCookie).expect(200);
        expect(member.body).toMatchObject({ activeBackups: 0 });
      });

      it('sums the storage the owner pays for now, and none for a member', async () => {
        const [owned, members, others] = await Promise.all(
          [userId, memberId, otherId].map((id) =>
            db.selectFrom('connections').select('id').where('userId', '=', id).executeTakeFirstOrThrow(),
          ),
        );
        await testUtils.setConnectionBillableBytes(owned.id, 100);
        await testUtils.setConnectionBillableBytes(members.id, 50);
        await testUtils.setConnectionBillableBytes(others.id, 25);
        expect(await getBilling()).toMatchObject({ billableBytes: 100 });

        await testUtils.joinFamily(memberId, userId);

        expect(await getBilling()).toMatchObject({ billableBytes: 150 });
        const member = await request(app.getHttpServer()).get('/api/billing').set('Cookie', memberCookie).expect(200);
        expect(member.body).toMatchObject({ billableBytes: 0 });
      });

      it('bills the owner for the highest total its members reached together', async () => {
        await testUtils.createFamilyStay(memberId, userId, longAgo);
        await store(userId, [
          [at(yesterday, 6), 1000],
          [at(yesterday, 12), 0],
          [at(today, 0), 0],
        ]);

        await store(memberId, [
          [at(yesterday, 6), 0],
          [at(yesterday, 12), 1000],
          [at(yesterday, 18), 2000],
          [at(today, 0), 0],
        ]);

        await usage.runJobs(new Date());

        expect(await billedTo(userId)).toBe(66);
      });

      it('bills the owner, not the member, for the day a member leaves and subscribes', async () => {
        await testUtils.createFamilyStay(memberId, userId, longAgo, at(yesterday, 1));
        await testUtils.createFamilyStay(memberId, memberId, at(yesterday, 1));
        await subscribeDirectly(memberId, at(yesterday, 1));
        await store(memberId, [
          [at(yesterday, 12), 1000],
          [at(today, 0), 1000],
        ]);

        await usage.runJobs(new Date());

        expect(await billedTo(userId)).toBe(33);
        expect(await billedTo(memberId)).toBe(0);
      });

      it('bills a day with only a short stay in the family', async () => {
        await testUtils.createFamilyStay(memberId, memberId, longAgo, at(yesterday, 10));
        await testUtils.createFamilyStay(memberId, userId, at(yesterday, 10), at(yesterday, 11));
        await testUtils.createFamilyStay(memberId, memberId, at(yesterday, 11));
        await store(memberId, [
          [at(yesterday, 20), 1000],
          [at(today, 0), 1000],
        ]);

        await usage.runJobs(new Date());

        expect(await billedTo(userId)).toBe(33);
      });

      it('bills a move between two paying families to the first only', async () => {
        await subscribeDirectly(otherId, at(yesterday, 0));
        await testUtils.createFamilyStay(memberId, otherId, longAgo, at(yesterday, 10));
        await testUtils.createFamilyStay(memberId, userId, at(yesterday, 10));
        await store(memberId, [
          [at(yesterday, 12), 1000],
          [at(today, 0), 1000],
        ]);

        await usage.runJobs(new Date());

        expect(await billedTo(otherId)).toBe(33);
        expect(await billedTo(userId)).toBe(0);
      });

      it('passes over a family whose owner was not paying that day', async () => {
        await testUtils.createFamilyStay(memberId, otherId, longAgo, at(yesterday, 10));
        await testUtils.createFamilyStay(memberId, userId, at(yesterday, 10));
        await store(memberId, [
          [at(yesterday, 12), 1000],
          [at(today, 0), 1000],
        ]);

        await usage.runJobs(new Date());

        expect(await billedTo(userId)).toBe(33);
      });

      it('leaves out someone who joined after the day ended', async () => {
        await testUtils.createFamilyStay(memberId, memberId, longAgo, at(today, 0));
        await testUtils.createFamilyStay(memberId, userId, at(today, 0));
        await store(memberId, [
          [at(yesterday, 12), 1000],
          [at(today, 0), 1000],
        ]);

        await usage.runJobs(new Date());

        expect(await billedTo(userId)).toBe(0);
      });

      it('does not bill a day again when an earlier subscription is learned of late', async () => {
        await testUtils.createFamilyStay(memberId, otherId, longAgo, at(yesterday, 10));
        await testUtils.createFamilyStay(memberId, userId, at(yesterday, 10));
        await store(memberId, [
          [at(yesterday, 12), 1000],
          [at(today, 0), 1000],
        ]);

        await usage.runJobs(new Date());

        await subscribeDirectly(otherId, at(yesterday, 0));
        await usage.runJobs(new Date());

        expect(await billedTo(userId)).toBe(33);
        expect(await billedTo(otherId)).toBe(0);
      });

      it("waits for readings from every member's storage cluster", async () => {
        await testUtils.createFamilyStay(memberId, userId, longAgo);
        await store(userId, [[at(today, 0), 1000]]);
        const repository = await testUtils.createRepository(memberId);
        await db
          .updateTable('repositories')
          .set({ storageClusterCode: 'late' })
          .where('id', '=', repository.id)
          .execute();
        await recordMeterAt(repository.id, at(yesterday, 12), 1000 * MB, 10);

        await usage.runJobs(new Date());
        expect(await billedTo(userId)).toBeUndefined();

        await recordMeterAt(repository.id, at(today, 0), 1000 * MB, 10);
        await usage.runJobs(new Date());
        expect(await billedTo(userId)).toBe(33);
      });
    });

    it('counts the storage a day starts with, before its first reading', async () => {
      const today = toUtcDay(new Date());
      const yesterday = addUtcDays(today, -1);
      await subscribe({ startedAt: startOfUtcDay(yesterday) });
      const repository = await testUtils.createRepository(userId);
      await recordMeterAt(repository.id, new Date(startOfUtcDay(yesterday).getTime() - 60_000), 2000 * MB, 10);
      await recordMeter(yesterday, 1000 * MB, 10);
      await recordMeter(today, 1000 * MB, 10);

      await usage.runJobs(new Date());

      expect(await getUsageRecords()).toEqual([{ day: yesterday, megabyteMonths: 66 }]);
    });

    it('counts the storage a day starts with for a repository deleted before the job runs', async () => {
      const today = toUtcDay(new Date());
      const yesterday = addUtcDays(today, -1);
      await subscribe({ startedAt: startOfUtcDay(yesterday) });
      const deleted = await testUtils.createRepository(userId, 'Deleted');
      const kept = await testUtils.createRepository(userId, 'Kept');
      await recordMeterAt(deleted.id, new Date(startOfUtcDay(yesterday).getTime() - 60_000), 2000 * MB, 10);
      await recordMeterAt(deleted.id, new Date(startOfUtcDay(yesterday).getTime() + DAY / 2), 0, 0);
      await recordMeterAt(kept.id, new Date(startOfUtcDay(today).getTime() + DAY / 2), 0, 0);

      await deleteRepository(deleted.id);
      await usage.runJobs(new Date());

      expect(await getUsageRecords()).toEqual([{ day: yesterday, megabyteMonths: 66 }]);
    });

    it('bills a deleted repository on the day it was deleted, and not on later days', async () => {
      const today = toUtcDay(new Date());
      const yesterday = addUtcDays(today, -1);
      const tomorrow = addUtcDays(today, 1);
      const noon = (day: string) => new Date(startOfUtcDay(day).getTime() + DAY / 2);
      await subscribe({ startedAt: startOfUtcDay(yesterday) });
      const deleted = await testUtils.createRepository(userId, 'Deleted');
      const kept = await testUtils.createRepository(userId, 'Kept');
      await recordMeterAt(deleted.id, noon(yesterday), 1000 * MB, 10);
      await recordMeterAt(deleted.id, new Date(Date.now() - 1000), 1000 * MB, 10);
      for (const day of [yesterday, today, tomorrow, addUtcDays(today, 2)]) {
        await recordMeterAt(kept.id, noon(day), 0, 0);
      }

      await deleteRepository(deleted.id);
      await usage.runJobs(noon(addUtcDays(today, 2)));

      expect(await getUsageRecords()).toEqual([
        { day: yesterday, megabyteMonths: 33 },
        { day: today, megabyteMonths: 33 },
        { day: tomorrow, megabyteMonths: 0 },
      ]);
    });

    it('bills the repositories of a deleted connection on the day it was deleted, and not on later days', async () => {
      const today = toUtcDay(new Date());
      const yesterday = addUtcDays(today, -1);
      const tomorrow = addUtcDays(today, 1);
      const noon = (day: string) => new Date(startOfUtcDay(day).getTime() + DAY / 2);
      await subscribe({ startedAt: startOfUtcDay(yesterday) });
      const connection = await testUtils.createConnection(userId, 'immich', 'laptop');
      const deleted = await testUtils.createRepositoryForConnection(userId, connection.id, 'Deleted');
      const kept = await testUtils.createRepository(userId, 'Kept');
      await recordMeterAt(deleted.id, noon(yesterday), 1000 * MB, 10);
      await recordMeterAt(deleted.id, new Date(Date.now() - 1000), 1000 * MB, 10);
      for (const day of [yesterday, today, tomorrow, addUtcDays(today, 2)]) {
        await recordMeterAt(kept.id, noon(day), 0, 0);
      }

      await deleteConnection(connection.id);
      await usage.runJobs(noon(addUtcDays(today, 2)));

      expect(await getUsageRecords()).toEqual([
        { day: yesterday, megabyteMonths: 33 },
        { day: today, megabyteMonths: 33 },
        { day: tomorrow, megabyteMonths: 0 },
      ]);
    });

    it('records the day a subscription starts when it starts before noon', async () => {
      const today = toUtcDay(new Date());
      await subscribe({ startedAt: new Date(startOfUtcDay(addUtcDays(today, -2)).getTime() + 5 * 3_600_000) });
      await testUtils.createRepository(userId);
      await recordMeter(addUtcDays(today, -2), 1000 * MB, 10);
      await recordMeter(addUtcDays(today, -1), 1000 * MB, 10);
      await recordMeter(today, 1000 * MB, 10);

      await usage.runJobs(new Date());

      const recorded = await getUsageRecords();
      expect(recorded.map(({ day }) => day)).toEqual([addUtcDays(today, -2), addUtcDays(today, -1)]);
    });

    it('reports a growing total each day, so the provider bills the period’s latest total', async () => {
      await subscribe({ startedAt: startOfUtcDay(addUtcDays(toUtcDay(new Date()), -2)) });
      await testUtils.createRepository(userId);
      const today = toUtcDay(new Date());
      await recordMeter(addUtcDays(today, -2), 1000 * MB, 10);
      await recordMeter(addUtcDays(today, -1), 2000 * MB, 10);
      await usage.runJobs(new Date(Date.now() - DAY));
      await recordMeter(today, 2000 * MB, 10);

      await usage.runJobs(new Date());

      expect(provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths)).toEqual([33, 99]);
      const customer = provider.customers.get('foo')!;
      expect(await provider.getUsageTotal(customer, new Date(Date.now() - 10 * DAY), new Date())).toBe(99);
    });

    it('reports the last days of a finished period as that period’s total, apart from the new period', async () => {
      const today = toUtcDay(new Date());
      const renewal = new Date(startOfUtcDay(addUtcDays(today, -2)).getTime() + 18 * 3_600_000);
      await subscribe({ startedAt: startOfUtcDay(addUtcDays(toUtcDay(new Date()), -3)), currentPeriodStart: renewal });
      provider.invoices.set('in_1', {
        providerInvoiceId: 'in_1',
        providerSubscriptionId: 'sub_1',
        status: 'draft',
        periodStart: new Date(renewal.getTime() - 30 * DAY),
        periodEnd: renewal,
        subtotal: 0,
        tax: 0,
        total: 0,
        megabyteMonths: 0,
        currency: 'usd',
        documentUrl: null,
        paidAt: null,
      });

      await deliver({ id: 'evt_created', type: 'invoice.created', subscriptionId: 'sub_1', invoiceId: 'in_1' }).expect(
        204,
      );

      await testUtils.createRepository(userId);
      for (const offset of [-3, -2, -1, 0]) {
        await recordMeter(addUtcDays(today, offset), 1000 * MB, 10);
      }

      await usage.runJobs(new Date());

      expect(
        provider.meterEvents.map(({ key, megabyteMonths }) => ({ day: key.split(':')[1], megabyteMonths })),
      ).toEqual([
        { day: addUtcDays(today, -2), megabyteMonths: 66 },
        { day: addUtcDays(today, -1), megabyteMonths: 33 },
      ]);
    });

    it('holds back the last days of a finished period until its statement arrives', async () => {
      const today = toUtcDay(new Date());
      const renewal = new Date(startOfUtcDay(addUtcDays(today, -2)).getTime() + 18 * 3_600_000);
      await subscribe({ startedAt: startOfUtcDay(addUtcDays(toUtcDay(new Date()), -3)), currentPeriodStart: renewal });
      await testUtils.createRepository(userId);
      for (const offset of [-3, -2, -1, 0]) {
        await recordMeter(addUtcDays(today, offset), 1000 * MB, 10);
      }

      await usage.runJobs(new Date());

      expect(provider.meterEvents.map(({ key }) => key.split(':')[1])).toEqual([addUtcDays(today, -1)]);
      const unreported = await db
        .selectFrom('billingUsageRecords')
        .select('day')
        .where('reportedAt', 'is', null)
        .orderBy('day')
        .execute();
      expect(unreported.map(({ day }) => toUtcDay(day))).toEqual([addUtcDays(today, -3), addUtcDays(today, -2)]);
    });

    it('waits for every storage cluster that holds the subscriber’s repositories', async () => {
      await subscribe({ startedAt: startOfUtcDay(addUtcDays(toUtcDay(new Date()), -2)) });
      const fresh = await testUtils.createRepository(userId, 'fresh');
      const lagging = await testUtils.createRepository(userId, 'lagging');
      await db
        .updateTable('repositories')
        .set({ storageClusterCode: 'lagging' })
        .where('id', '=', lagging.id)
        .execute();
      const today = toUtcDay(new Date());
      const noon = (day: string) => new Date(startOfUtcDay(day).getTime() + DAY / 2);

      for (const day of [addUtcDays(today, -2), addUtcDays(today, -1), today]) {
        await recordMeterAt(fresh.id, noon(day), 1000 * MB, 10);
      }

      await recordMeterAt(lagging.id, noon(addUtcDays(today, -2)), 1000 * MB, 10);

      await usage.runJobs(new Date());
      expect(await getUsageRecords()).toEqual([]);

      await recordMeterAt(lagging.id, noon(addUtcDays(today, -1)), 1000 * MB, 10);
      await recordMeterAt(lagging.id, noon(today), 1000 * MB, 10);
      await usage.runJobs(new Date());
      expect(await getUsageRecords()).toEqual([
        { day: addUtcDays(today, -2), megabyteMonths: 66 },
        { day: addUtcDays(today, -1), megabyteMonths: 66 },
      ]);
    });

    it('bills the highest total the account reached on a day, not each repository’s own peak', async () => {
      await subscribe({ startedAt: startOfUtcDay(addUtcDays(toUtcDay(new Date()), -1)) });
      const first = await testUtils.createRepository(userId, 'first');
      const second = await testUtils.createRepository(userId, 'second');
      const yesterday = addUtcDays(toUtcDay(new Date()), -1);
      const at = (hour: number) => new Date(startOfUtcDay(yesterday).getTime() + hour * 3_600_000);
      await recordMeterAt(first.id, at(6), 2000 * MB, 10);
      await recordMeterAt(second.id, at(6), 1000 * MB, 10);
      await recordMeterAt(first.id, at(12), 2500 * MB, 10);
      await recordMeterAt(first.id, at(18), 1000 * MB, 10);
      await recordMeterAt(second.id, at(18), 2000 * MB, 10);
      await recordMeterAt(first.id, new Date(), 1000 * MB, 10);

      await usage.runJobs(new Date());

      expect(await getUsageRecords()).toEqual([{ day: yesterday, megabyteMonths: 115 }]);
    });

    it('resumes recording from the last recorded day after a long outage', async () => {
      await subscribe({
        startedAt: startOfUtcDay(addUtcDays(toUtcDay(new Date()), -11)),
        currentPeriodStart: new Date(Date.now() - 12 * DAY),
      });

      const repository = await testUtils.createRepository(userId);
      const today = toUtcDay(new Date());
      const days = Array.from({ length: 11 }, (_, index) => addUtcDays(today, index - 11));
      const sizeOn = (index: number) => (index + 1) * 1000 * MB;
      for (const [index, day] of days.entries()) {
        await recordMeter(day, sizeOn(index), 10);
      }

      await usage.runJobs(new Date(Date.now() - 5 * DAY));
      await recordMeterAt(repository.id, new Date(startOfUtcDay(days[0]).getTime() + (DAY * 3) / 4), 50_000 * MB, 10);
      await recordMeter(today, 1000 * MB, 10);
      await usage.runJobs(new Date());

      expect(await getUsageRecords()).toEqual(
        days.map((day, index) => ({ day, megabyteMonths: dayMegabyteMonths(sizeOn(index)) })),
      );
    });

    it('records 0 for every day with no readings of its own, and does not correct it later', async () => {
      const today = toUtcDay(new Date());
      await subscribe({ startedAt: startOfUtcDay(addUtcDays(today, -4)) });
      await testUtils.createRepository(userId);
      await recordMeter(addUtcDays(today, -4), 1000 * MB, 10);
      await recordMeter(addUtcDays(today, -1), 1000 * MB, 10);
      await recordMeter(today, 1000 * MB, 10);

      await usage.runJobs(new Date());
      await recordMeter(addUtcDays(today, -3), 1000 * MB, 10);
      await recordMeter(addUtcDays(today, -2), 1000 * MB, 10);
      await recordMeter(today, 1000 * MB, 10);
      await usage.runJobs(new Date());

      expect(await getUsageRecords()).toEqual([
        { day: addUtcDays(today, -4), megabyteMonths: 33 },
        { day: addUtcDays(today, -3), megabyteMonths: 0 },
        { day: addUtcDays(today, -2), megabyteMonths: 0 },
        { day: addUtcDays(today, -1), megabyteMonths: 33 },
      ]);
    });

    it('records the days an ended subscription still covered', async () => {
      const today = toUtcDay(new Date());
      await subscribe({ startedAt: startOfUtcDay(addUtcDays(toUtcDay(new Date()), -2)) });
      await testUtils.createRepository(userId);
      for (const offset of [-2, -1, 0]) {
        await recordMeter(addUtcDays(today, offset), 1000 * MB, 10);
      }

      Object.assign(provider.subscriptions.get('sub_1')!, {
        status: BillingStatus.Inactive,
        inactiveReason: BillingInactiveReason.Cancelled,
        endedAt: new Date(startOfUtcDay(addUtcDays(today, -1)).getTime() + 18 * 3_600_000),
      });

      await deliver({ id: 'evt_ended', type: 'customer.subscription.deleted', subscriptionId: 'sub_1' }).expect(204);

      await usage.runJobs(new Date());

      const recorded = await getUsageRecords();
      expect(recorded.map(({ day }) => day)).toEqual([addUtcDays(today, -2), addUtcDays(today, -1)]);
    });

    describe('after resubscribing', () => {
      const today = toUtcDay(new Date());
      const previousEnd = addUtcDays(today, -6);
      const restart = addUtcDays(today, -2);
      const daysFrom = (from: number) =>
        Array.from({ length: 1 - from }, (_, index) => addUtcDays(today, from + index)).filter((day) => day < today);

      const insertSubscription = (
        billingCustomerId: string,
        providerSubscriptionId: string,
        startedAt: Date,
        endedAt: Date | null = null,
      ) =>
        db
          .insertInto('billingSubscriptions')
          .values({
            billingCustomerId,
            provider: BillingProviderName.Fake,
            providerSubscriptionId,
            providerPriceId: 'price_1',
            route: BillingRoute.ProviderMerchant,
            status: endedAt ? BillingStatus.Inactive : BillingStatus.Active,
            inactiveReason: endedAt ? BillingInactiveReason.Cancelled : null,
            currency: 'usd',
            startedAt,
            currentPeriodStart: startedAt,
            currentPeriodEnd: endedAt ?? startOfUtcDay(addUtcDays(today, 20)),
            endedAt,
            syncedAt: new Date(),
          })
          .returning('id')
          .executeTakeFirstOrThrow();

      const billFor = (billingSubscriptionId: string, endedDay: string) =>
        db
          .insertInto('billingUsageRecords')
          .values({
            billingSubscriptionId,
            day: startOfUtcDay(addUtcDays(endedDay, -1)),
            userIds: [userId],
            billableBytes: 1000 * MB,
            megabyteMonths: 33,
            unitAmountDecimal: '0.001',
            currency: 'usd',
            reportedAt: new Date(),
          })
          .execute();

      const resubscribe = async ({ previouslyBilled = true, endedDay = previousEnd } = {}) => {
        const customer = await db
          .insertInto('billingCustomers')
          .values({ userId, provider: BillingProviderName.Fake, providerCustomerId: `cus_${userId}` })
          .returning('id')
          .executeTakeFirstOrThrow();
        const previous = await insertSubscription(
          customer.id,
          'sub_previous',
          startOfUtcDay(addUtcDays(endedDay, -14)),
          startOfUtcDay(endedDay),
        );

        await (previouslyBilled
          ? billFor(previous.id, endedDay)
          : db
              .updateTable('billingSubscriptions')
              .set({ status: BillingStatus.New, inactiveReason: null })
              .where('id', '=', previous.id)
              .execute());

        const next = await insertSubscription(customer.id, 'sub_next', startOfUtcDay(restart));

        return next.id;
      };

      const storeEachDay = async (megabytesOn: (day: string) => number, from = -7) => {
        await testUtils.createRepository(userId);

        for (const day of [...daysFrom(from), today]) {
          await recordMeter(day, megabytesOn(day) * MB, 10);
        }
      };

      const recordedFor = async (billingSubscriptionId: string) => {
        const records = await db
          .selectFrom('billingUsageRecords')
          .select(['day', 'megabyteMonths', 'entitled'])
          .where('billingSubscriptionId', '=', billingSubscriptionId)
          .orderBy('day')
          .execute();

        return records.map(({ day, megabyteMonths, entitled }) => ({
          day: toUtcDay(day),
          megabyteMonths: Number(megabyteMonths),
          entitled,
        }));
      };

      const recordedDaysFor = async (billingSubscriptionId: string) => {
        const records = await recordedFor(billingSubscriptionId);

        return records.map(({ day }) => day);
      };

      it('bills the days data was held between subscriptions on the first statement of the next, once', async () => {
        const subscriptionId = await resubscribe();
        await storeEachDay(() => 1000);

        await usage.runJobs(new Date());
        await usage.runJobs(new Date());

        expect(await recordedFor(subscriptionId)).toEqual(
          daysFrom(-6).map((day) => ({ day, megabyteMonths: 33, entitled: false })),
        );
        expect(provider.meterEvents.map(({ key, megabyteMonths }) => ({ key, megabyteMonths }))).toEqual([
          { key: `${subscriptionId}:${addUtcDays(today, -1)}`, megabyteMonths: 6 * 33 },
        ]);
        expect(await getBilling()).toMatchObject({ estimate: { megabyteMonths: 6 * 33 } });
        const { periods } = await getBillingUsage();
        expect(periods.map(({ usage }: { usage: unknown[] }) => usage.length)).toEqual([6]);
      });

      it('meters the earlier subscription first when neither has usage recorded yet', async () => {
        const subscriptionId = await resubscribe();
        await db.deleteFrom('billingUsageRecords').execute();
        await storeEachDay(() => 1000, -21);
        const repository = app.get(BillingUsageRepository);
        const toRecord = repository.getSubscriptionsToRecord.bind(repository);
        jest.spyOn(repository, 'getSubscriptionsToRecord').mockImplementationOnce(async (endedSince) => {
          const oldestFirst = await toRecord(endedSince);

          return oldestFirst.toReversed();
        });

        await usage.runJobs(new Date());

        expect(await recordedDaysFor(subscriptionId)).toEqual(daysFrom(-6));
      });

      it('bills the days between subscriptions only on the first statement after a renewal', async () => {
        const subscriptionId = await resubscribe();
        const renewal = new Date(startOfUtcDay(addUtcDays(today, -1)).getTime() + 6 * 3_600_000);
        await db
          .updateTable('billingSubscriptions')
          .set({ currentPeriodStart: renewal })
          .where('id', '=', subscriptionId)
          .execute();
        await db
          .insertInto('billingStatements')
          .values({
            billingSubscriptionId: subscriptionId,
            provider: BillingProviderName.Fake,
            providerInvoiceId: 'in_first',
            status: 'paid',
            periodStart: startOfUtcDay(restart),
            periodEnd: renewal,
            megabyteMonths: 5 * 33,
            subtotal: 165,
            tax: 0,
            total: 165,
            currency: 'usd',
            syncedAt: new Date(),
          })
          .execute();
        await storeEachDay(() => 1000);

        await usage.runJobs(new Date());

        expect(provider.meterEvents.map(({ key, megabyteMonths }) => ({ key, megabyteMonths }))).toEqual([
          { key: `${subscriptionId}:${addUtcDays(today, -2)}`, megabyteMonths: 5 * 33 },
          { key: `${subscriptionId}:${addUtcDays(today, -1)}`, megabyteMonths: 33 },
        ]);
        expect(await getBilling()).toMatchObject({
          estimate: { megabyteMonths: 33, carriedOverMegabyteMonths: 0 },
          statements: [{ megabyteMonths: 5 * 33, carriedForward: false }],
        });
        const { periods } = await getBillingUsage();
        expect(periods.map(({ usage }: { usage: { day: string }[] }) => usage.map(({ day }) => day))).toEqual([
          [addUtcDays(today, -1)],
          daysFrom(-6).filter((day) => day < addUtcDays(today, -1)),
        ]);
      });

      it('bills at most the retention period between subscriptions', async () => {
        const endedDay = addUtcDays(today, -40);
        const subscriptionId = await resubscribe({ endedDay });
        await storeEachDay(() => 1000, -41);

        await usage.runJobs(new Date());

        expect(await recordedDaysFor(subscriptionId)).toEqual([
          ...Array.from({ length: BILLING_RETENTION_DAYS }, (_, index) => addUtcDays(endedDay, index)),
          ...daysFrom(-2),
        ]);
      });

      it('reports the days between subscriptions no earlier than the next subscription starts', async () => {
        await resubscribe();
        await storeEachDay(() => 1000);
        await db.deleteFrom('repositoryMeterHistory').where('timestamp', '>=', startOfUtcDay(restart)).execute();
        await db
          .updateTable('repositoryMeter')
          .set({ timestamp: startOfUtcDay(restart) })
          .execute();

        await usage.runJobs(new Date());

        expect(
          provider.meterEvents.map(({ key, megabyteMonths, timestamp }) => ({ key, megabyteMonths, timestamp })),
        ).toEqual([expect.objectContaining({ megabyteMonths: 4 * 33, timestamp: startOfUtcDay(restart) })]);
      });

      it('bills nothing between subscriptions for days that held no data', async () => {
        const subscriptionId = await resubscribe();
        await storeEachDay((day) => (day < addUtcDays(previousEnd, 2) ? 1000 : 0));

        await usage.runJobs(new Date());

        expect(await recordedFor(subscriptionId)).toEqual([
          { day: previousEnd, megabyteMonths: 33, entitled: false },
          { day: addUtcDays(previousEnd, 1), megabyteMonths: 33, entitled: false },
          { day: addUtcDays(previousEnd, 2), megabyteMonths: 33, entitled: false },
          { day: restart, megabyteMonths: 0, entitled: false },
          { day: addUtcDays(restart, 1), megabyteMonths: 0, entitled: false },
        ]);
      });

      it('bills no day between subscriptions when nothing was stored', async () => {
        const subscriptionId = await resubscribe();
        await storeEachDay(() => 0);

        await usage.runJobs(new Date());

        expect(await recordedDaysFor(subscriptionId)).toEqual([restart, addUtcDays(restart, 1)]);
      });

      it('records entitled days between subscriptions as free', async () => {
        const subscriptionId = await resubscribe();
        await db
          .insertInto('billingEntitlements')
          .values({
            userId,
            createdAt: new Date('2026-01-01'),
            endsAt: startOfUtcDay(addUtcDays(previousEnd, 2)),
            reason: 'test',
            createdBy: 'test-admin',
          })
          .execute();
        await storeEachDay(() => 1000);

        await usage.runJobs(new Date());

        expect(await recordedFor(subscriptionId)).toEqual(
          daysFrom(-6).map((day) => ({
            day,
            megabyteMonths: day < addUtcDays(previousEnd, 2) ? 0 : 33,
            entitled: day < addUtcDays(previousEnd, 2),
          })),
        );
      });

      it('starts at the subscription’s own start when the earlier one was never paid for', async () => {
        const subscriptionId = await resubscribe({ previouslyBilled: false });
        await storeEachDay(() => 1000);

        await usage.runJobs(new Date());

        expect(await recordedDaysFor(subscriptionId)).toEqual([restart, addUtcDays(restart, 1)]);
      });

      it('leaves a first subscription starting at its own start', async () => {
        const customer = await db
          .insertInto('billingCustomers')
          .values({ userId, provider: BillingProviderName.Fake, providerCustomerId: `cus_${userId}` })
          .returning('id')
          .executeTakeFirstOrThrow();
        const { id } = await insertSubscription(customer.id, 'sub_first', startOfUtcDay(restart));
        await storeEachDay(() => 1000);

        await usage.runJobs(new Date());

        expect(await recordedDaysFor(id)).toEqual([restart, addUtcDays(restart, 1)]);
      });
    });

    it('counts usage in the period its noon timestamp falls in', async () => {
      const today = toUtcDay(new Date());
      const renewal = new Date(startOfUtcDay(addUtcDays(today, -2)).getTime() + 18 * 3_600_000);
      await subscribe({ startedAt: startOfUtcDay(addUtcDays(toUtcDay(new Date()), -3)), currentPeriodStart: renewal });
      await testUtils.createRepository(userId);
      for (const offset of [-3, -2, -1, 0]) {
        await recordMeter(addUtcDays(today, offset), 1000 * MB, 10);
      }

      await usage.runJobs(new Date());

      const billing = await getBilling();
      expect(billing.estimate.megabyteMonths).toBe(33);
      expect(await getBillingUsage()).toEqual({
        periods: [expect.objectContaining({ usage: [{ day: addUtcDays(today, -1), megabyteMonths: 33 }] })],
      });
    });

    it('lists the usage of earlier periods after the current one, once each', async () => {
      const today = toUtcDay(new Date());
      const renewal = startOfUtcDay(addUtcDays(today, -2));
      const startedAt = startOfUtcDay(addUtcDays(today, -4));
      await subscribe({ startedAt, currentPeriodStart: renewal });
      await testUtils.createRepository(userId);
      for (const offset of [-4, -3, -2, -1, 0]) {
        await recordMeter(addUtcDays(today, offset), 1000 * MB, 10);
      }

      await usage.runJobs(new Date());
      for (const id of ['in_first', 'in_reissued']) {
        provider.invoices.set(id, {
          providerInvoiceId: id,
          providerSubscriptionId: 'sub_1',
          status: 'paid',
          periodStart: startedAt,
          periodEnd: renewal,
          subtotal: 0,
          tax: 0,
          total: 0,
          megabyteMonths: 66,
          currency: 'usd',
          documentUrl: null,
          paidAt: null,
        });

        await deliver({ id: `evt_${id}`, type: 'invoice.paid', subscriptionId: 'sub_1', invoiceId: id }).expect(204);
      }

      const { periods } = await getBillingUsage();
      expect(periods.map(({ periodStart }: { periodStart: string }) => periodStart)).toEqual([
        renewal.toISOString(),
        startedAt.toISOString(),
      ]);

      expect(periods.map((period: { usage: { day: string }[] }) => period.usage.map(({ day }) => day))).toEqual([
        [addUtcDays(today, -2), addUtcDays(today, -1)],
        [addUtcDays(today, -4), addUtcDays(today, -3)],
      ]);
    });

    it('does not record a day the meter has not finished', async () => {
      await subscribe({ startedAt: startOfUtcDay(addUtcDays(toUtcDay(new Date()), -1)) });
      await testUtils.createRepository(userId);
      await recordMeter(addUtcDays(toUtcDay(new Date()), -1), 1000 * MB, 10);

      await usage.runJobs(new Date());

      expect(await db.selectFrom('billingUsageRecords').selectAll().execute()).toHaveLength(0);
    });

    it('never charges for storage before the subscription started', async () => {
      await subscribe({ startedAt: new Date() });
      await testUtils.createRepository(userId);
      const today = toUtcDay(new Date());
      await recordMeter(addUtcDays(today, -1), 1000 * MB, 10);
      await recordMeter(today, 1000 * MB, 10);

      await usage.runJobs(new Date());

      expect(await db.selectFrom('billingUsageRecords').selectAll().execute()).toHaveLength(0);
    });

    it('resends an unconfirmed report within the provider’s deduplication window under the same identifier', async () => {
      await subscribe({ startedAt: startOfUtcDay(addUtcDays(toUtcDay(new Date()), -1)) });
      await testUtils.createRepository(userId);
      const today = toUtcDay(new Date());
      await recordMeter(addUtcDays(today, -1), 1000 * MB, 10);
      await recordMeter(today, 1000 * MB, 10);
      const now = new Date();
      provider.now = now;
      provider.loseUsageReportResponses = true;
      await usage.runJobs(now);
      const [unconfirmed] = await db.selectFrom('billingUsageRecords').selectAll().execute();
      expect(unconfirmed.reportedAt).toBeNull();

      provider.loseUsageReportResponses = false;
      const later = new Date(now.getTime() + 3_600_000);
      provider.now = later;
      await usage.runJobs(later);

      const [record] = await db.selectFrom('billingUsageRecords').selectAll().execute();
      expect(record.reportedAt).not.toBeNull();
      expect(provider.meterEvents).toHaveLength(1);
    });

    it('resends the same total when the provider no longer recognises an unconfirmed report', async () => {
      await subscribe({ startedAt: startOfUtcDay(addUtcDays(toUtcDay(new Date()), -1)) });
      await testUtils.createRepository(userId);
      const today = toUtcDay(new Date());
      await recordMeter(addUtcDays(today, -1), 1000 * MB, 10);
      await recordMeter(today, 1000 * MB, 10);
      const now = new Date();
      provider.now = now;
      provider.loseUsageReportResponses = true;
      await usage.runJobs(now);
      const [unconfirmed] = await db.selectFrom('billingUsageRecords').selectAll().execute();
      expect(unconfirmed.reportedAt).toBeNull();

      provider.loseUsageReportResponses = false;
      const nextDay = new Date(now.getTime() + 25 * 3_600_000);
      provider.now = nextDay;
      await usage.runJobs(nextDay);

      const [record] = await db.selectFrom('billingUsageRecords').selectAll().execute();
      expect(record.reportedAt).not.toBeNull();
      expect(provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths)).toEqual([33, 33]);
    });

    it('keeps a failed report for the next run', async () => {
      await subscribe({ startedAt: startOfUtcDay(addUtcDays(toUtcDay(new Date()), -1)) });
      await testUtils.createRepository(userId);
      const today = toUtcDay(new Date());
      await recordMeter(addUtcDays(today, -1), 1000 * MB, 10);
      await recordMeter(today, 1000 * MB, 10);
      provider.failUsageReports = true;

      await usage.runJobs(new Date());
      const [failed] = await db.selectFrom('billingUsageRecords').selectAll().execute();
      expect(failed).toMatchObject({ reportedAt: null, reportAttempts: 1, lastReportError: 'provider unavailable' });

      provider.failUsageReports = false;
      await usage.runJobs(new Date());
      const [reported] = await db.selectFrom('billingUsageRecords').selectAll().execute();
      expect(reported.reportedAt).not.toBeNull();
      expect(provider.meterEvents).toHaveLength(1);
    });
  });
});
