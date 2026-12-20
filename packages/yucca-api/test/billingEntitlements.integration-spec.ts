import { EmailRepository } from '@common/server/email';
import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Insertable, Kysely } from 'kysely';
import { MB } from 'src/constants.js';
import { apiEnv } from 'src/env.api.js';
import { env } from 'src/env.js';
import { AdminOidcRepository } from 'src/repositories/adminOidc.repository.js';
import { BillingEntitlementRepository } from 'src/repositories/billingEntitlement.repository.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { StorageOfferRepository } from 'src/repositories/storageOffer.repository.js';
import { BillingProviderName, BillingRoute, BillingStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { BillingEntitlementTable } from 'src/schema/tables/billingEntitlement.table.js';
import { BillingUsageService } from 'src/services/billingUsage.service.js';
import { StorageGrantEmailService } from 'src/services/storageGrantEmail.service.js';
import { StorageOfferService } from 'src/services/storageOffer.service.js';
import { StorageOfferEmailService } from 'src/services/worker/storageOfferEmail.service.js';
import { getKyselyConfig } from 'src/utils/database.js';
import { entitlementAt } from 'src/utils/entitlement.js';
import { addUtcDays, dayMegabyteMonths, startOfUtcDay, toUtcDay } from 'src/utils/usageMath.js';
import request from 'supertest';
import { App } from 'supertest/types';
import * as adminModule from '../src/modules/admin.module.js';
import * as apiModule from '../src/modules/api.module.js';
import { FakeBillingProvider } from './fakeBillingProvider.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

const adminCookie = ['yucca-admin-sub=admin', 'yucca-admin-access-token=token'];
const longAgo = new Date('2026-01-01T00:00:00Z');
const future = () => new Date(Date.now() + 30 * 86_400_000);

describe('Billing entitlements (e2e)', () => {
  let app: INestApplication<App>;
  let adminApp: INestApplication<App>;
  let db: Kysely<DB>;
  let provider: FakeBillingProvider;
  let usage: BillingUsageService;
  let userId: string;
  let cookie: string;

  const today = toUtcDay(new Date());
  const yesterday = addUtcDays(today, -1);
  const dayBefore = addUtcDays(today, -2);
  const at = (day: string, hour: number) => new Date(startOfUtcDay(day).getTime() + hour * 3_600_000);

  const email = { isEnabled: jest.fn(() => true), send: jest.fn<EmailRepository['send']>(), sendBatch: jest.fn() };
  const admin = () => request(adminApp.getHttpServer());

  const grantPath = () => `/api/user/${userId}/billing/entitlements`;

  const grant = async (path: string, body: object) => {
    const { body: entitlement } = await admin().post(path).set('Cookie', adminCookie).send(body).expect(201);

    return entitlement as { id: string; emailStatus?: string };
  };

  const entitle = (entitlement: Partial<Insertable<BillingEntitlementTable>>) =>
    db
      .insertInto('billingEntitlements')
      .values({
        createdAt: longAgo,
        reason: 'test',
        createdBy: 'test-admin',
        ...entitlement,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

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

  const store = async (id: string, readings: [Date, number][], cluster?: string) => {
    const repository = await testUtils.createRepository(id);
    if (cluster) {
      await db
        .updateTable('repositories')
        .set({ storageClusterCode: cluster })
        .where('id', '=', repository.id)
        .execute();
    }
    const owner = await db
      .selectFrom('repositories')
      .innerJoin('connections', 'connections.id', 'repositories.connectionId')
      .select([
        'repositories.storageClusterCode',
        'repositories.userId',
        'repositories.connectionId',
        'connections.type as connectionType',
      ])
      .where('repositories.id', '=', repository.id)
      .executeTakeFirstOrThrow();

    for (const [timestamp, megabytes] of readings) {
      const reading = {
        repositoryId: repository.id,
        sizeBytes: megabytes * MB,
        objectCount: 10,
        storageClusterCode: owner.storageClusterCode,
        timestamp,
      };
      await db
        .insertInto('repositoryMeter')
        .values(reading)
        .onConflict((oc) => oc.column('repositoryId').doUpdateSet(reading))
        .execute();
      await db
        .insertInto('repositoryMeterHistory')
        .values({ ...reading, ...owner })
        .execute();
    }
  };

  const usageRecord = async (id: string, day = yesterday) => {
    const record = await db
      .selectFrom('billingUsageRecords')
      .innerJoin('billingSubscriptions', 'billingSubscriptions.id', 'billingUsageRecords.billingSubscriptionId')
      .innerJoin('billingCustomers', 'billingCustomers.id', 'billingSubscriptions.billingCustomerId')
      .select([
        'billingUsageRecords.billableBytes',
        'billingUsageRecords.entitled',
        'billingUsageRecords.megabyteMonths',
      ])
      .where('billingCustomers.userId', '=', id)
      .where('billingUsageRecords.day', '=', startOfUtcDay(day))
      .executeTakeFirst();

    return record
      ? {
          billableBytes: Number(record.billableBytes),
          entitled: record.entitled,
          megabyteMonths: Number(record.megabyteMonths),
        }
      : undefined;
  };

  const getBilling = async (session = cookie) => {
    const { body } = await request(app.getHttpServer()).get('/api/billing').set('Cookie', session).expect(200);

    return body;
  };

  const createRepository = (session = cookie) =>
    request(app.getHttpServer()).post('/api/repository').set('Cookie', session).send({ name: 'backup', worm: false });

  beforeAll(async () => {
    provider = new FakeBillingProvider();

    const apiFixture = await Test.createTestingModule({
      imports: apiModule.imports,
      controllers: apiModule.controllers,
      providers: [MetricService, ...apiModule.providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .overrideProvider(EmailRepository)
      .useValue(email)
      .overrideProvider(BillingProviderRepository)
      .useValue(provider)
      .compile();

    app = apiFixture.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('/api');
    await app.init();
    usage = app.get(BillingUsageService);

    const adminFixture = await Test.createTestingModule({
      imports: adminModule.imports,
      controllers: adminModule.controllers,
      providers: [MetricService, ...adminModule.providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .overrideProvider(AdminOidcRepository)
      .useValue({ onModuleInit: jest.fn(), fetchUserInfo: jest.fn().mockResolvedValue({ sub: 'admin' }) })
      .overrideProvider(EmailRepository)
      .useValue(email)
      .overrideProvider(BillingProviderRepository)
      .useValue(provider)
      .compile();

    adminApp = adminFixture.createNestApplication();
    adminApp.setGlobalPrefix('/api');
    await adminApp.init();

    db = new Kysely(getKyselyConfig());
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
    await adminApp.close();
  });

  beforeEach(async () => {
    email.send.mockReset().mockResolvedValue(undefined);
    email.isEnabled.mockReturnValue(true);
    await testUtils.resetDatabase();
    await db.deleteFrom('repositoryMeter').execute();
    Object.assign(provider, new FakeBillingProvider());
    env.BILLING_STARTS_AT = null;
    env.BILLING_MINIMUM_MEGABYTE_MONTHS = 0;
    env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = null;
    env.BILLING_MINIMUM_CHARGE = 0;
    const { user, session } = await testUtils.createUser('Owner', 'owner@example.com', 'owner');
    userId = user.id;
    cookie = `yucca-access-token=${session.accessToken}`;
    await testUtils.setFeatureOverride(userId, 'billing', true);
  });

  const sendDue = () =>
    new StorageOfferEmailService(
      adminApp.get(DatabaseRepository),
      adminApp.get(StorageOfferRepository),
      adminApp.get(StorageGrantEmailService),
    ).sendDue();

  it('allows only staff to issue or withdraw credits and protects retries and the private reason', async () => {
    const path = `/api/user/${userId}/billing/credits`;
    const data = {
      gigabyteMonths: 12_000,
      reason: 'private staff note',
      requestId: 'bd26ac1b-a116-4382-88e5-c9593ecab2ae',
      endsAt: null,
      emailTemplate: 'generic',
    };
    await admin().post(path).send(data).expect(401);
    await admin()
      .post(path)
      .set('Cookie', adminCookie)
      .send({ ...data, source: 'purchase' })
      .expect(400);
    await admin()
      .post(path)
      .set('Cookie', adminCookie)
      .send({ ...data, endsAt: longAgo.toISOString() })
      .expect(400);
    const first = await grant(path, data);
    const retry = await grant(path, data);
    expect(retry.id).toBe(first.id);
    expect(email.send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(email.send.mock.calls)).not.toContain(data.reason);
    expect(JSON.stringify(email.send.mock.calls)).toContain('12 TB-months');
    expect(await getBilling()).toMatchObject({ storageCredits: { available: 12_000_000 } });
    await admin().post(`${path}/${first.id}/revoke`).set('Cookie', adminCookie).expect(204);
    expect(await getBilling()).toMatchObject({ storageCredits: { available: 0 } });
  });

  const seed = async (amount: number) => {
    env.BILLING_STARTS_AT = at(yesterday, 0);
    env.BILLING_MINIMUM_MEGABYTE_MONTHS = 500_000;
    env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = 300;
    await db
      .insertInto('storageCredits')
      .values({
        userId,
        source: 'staff',
        megabyteMonths: amount,
        reference: 'example',
        createdAt: at(yesterday, 0),
        createdBy: 'staff',
        reason: 'private',
      })
      .execute();
    await store(userId, [
      [at(yesterday, 12), 100_000],
      [at(today, 0), 100_000],
    ]);
  };

  describe('storage credit metering', () => {
    it('covers a card-free account after using the last credits for the minimum', async () => {
      await seed(500_000);
      await usage.runJobs(new Date());
      await usage.runJobs(new Date());
      expect(await getBilling().then(({ storageCredits }) => storageCredits)).toMatchObject({
        access: true,
        available: 0,
        history: [{ spent: 500_000 }],
      });
      expect(await usageRecord(userId)).toBeUndefined();
      await createRepository().expect(201);
    });

    it('reserves unmetered storage against the remaining balance without spending it twice', async () => {
      await seed(500_000);
      await usage.runJobs(new Date());
      const repository = await testUtils.createRepository(userId);
      await testUtils.setConnectionBillableBytes(repository.connectionId, 20_000_000 * MB);
      expect(await getBilling()).toMatchObject({ storageCredits: { access: false, available: 0 } });
      await createRepository().expect(403);
      expect(await db.selectFrom('storageCreditDebits').selectAll().execute()).toHaveLength(1);
    });

    it('charges only the owner for a family and leaves a member’s credits untouched', async () => {
      await seed(1_000_000);
      const { user: member } = await testUtils.createUser('Member', 'member@example.com', 'member');
      await testUtils.setFeatureOverride(member.id, 'billing', true);
      await testUtils.createFamilyStay(member.id, userId, longAgo);
      await db
        .insertInto('storageCredits')
        .values({
          userId: member.id,
          source: 'staff',
          megabyteMonths: 500_000,
          reference: 'member',
          createdAt: at(yesterday, 0),
          createdBy: 'staff',
          reason: 'test',
        })
        .execute();
      await store(member.id, [
        [at(yesterday, 12), 250_000],
        [at(today, 0), 250_000],
      ]);
      await usage.runJobs(new Date());
      expect(await getBilling()).toMatchObject({ storageCredits: { available: 500_000 } });
      expect(await db.selectFrom('storageCreditDebits').selectAll().execute()).toHaveLength(1);
      const owner = await db
        .selectFrom('storageCreditDays')
        .select(['userIds', 'byteDays'])
        .where('userId', '=', userId)
        .executeTakeFirstOrThrow();
      expect(owner.userIds).toContain(member.id);
      expect(Number(owner.byteDays)).toBe(350_000 * MB);
    });

    it('keeps the discount on a recorded invoice after the wallet is deleted', async () => {
      await seed(250_000);
      await subscribeDirectly(userId, at(yesterday, 0));
      await usage.runJobs(new Date());
      await db.deleteFrom('repositories').where('userId', '=', userId).execute();
      await db
        .updateTable('billingSubscriptions')
        .set({ endedAt: new Date() })
        .where('providerSubscriptionId', '=', `sub_${userId}`)
        .execute();
      await admin().delete(`/api/user/${userId}`).set('Cookie', adminCookie).expect(204);
      expect(await db.selectFrom('storageCredits').selectAll().execute()).toHaveLength(0);
      const usageRecord = await db.selectFrom('billingUsageRecords').selectAll().executeTakeFirstOrThrow();
      expect(Number(usageRecord.creditFunded)).toBe(250_000);
    });

    it('uses a mid-period top-up against the open period without paying the base twice', async () => {
      await seed(500_000);
      env.BILLING_STARTS_AT = at(dayBefore, 0);
      await subscribeDirectly(userId, at(dayBefore, 0));
      await store(userId, [
        [at(dayBefore, 12), 150_000],
        [at(today, 0), 150_000],
      ]);
      await usage.runJobs(at(yesterday, 14));
      expect(await getBilling()).toMatchObject({ estimate: { amount: 300 } });
      await usage.runJobs(new Date());
      expect(await getBilling()).toMatchObject({ estimate: { amount: 0 } });
      expect(provider.meterEvents.at(-1)?.megabyteMonths).toBe(0);
      expect(await db.selectFrom('storageCreditDebits').selectAll().execute()).toHaveLength(1);
    });

    it.each([
      [500_000, 0],
      [250_000, 150],
    ])('covers the existing empty subscription minimum with %i credits', async (amount, cents) => {
      await seed(amount);
      await db.deleteFrom('repositoryMeterHistory').execute();
      await subscribeDirectly(userId, at(yesterday, 0));
      await usage.runJobs(new Date());
      expect(await getBilling()).toMatchObject({ storageCredits: { available: 0 }, estimate: { amount: cents } });
      expect(Math.round(provider.meterEvents[0].megabyteMonths * 0.0006)).toBe(cents);
    });

    it.each([28, 31])('deducts credits from exactly the same daily units for a %i-day subscription', async (days) => {
      await seed(1000);
      await subscribeDirectly(userId, at(dayBefore, 0));
      env.BILLING_STARTS_AT = at(dayBefore, 0);
      await db
        .updateTable('billingSubscriptions')
        .set({ currentPeriodEnd: at(addUtcDays(dayBefore, days), 0) })
        .where('providerSubscriptionId', '=', `sub_${userId}`)
        .execute();
      await store(userId, [
        [at(dayBefore, 12), 20_000_000],
        [at(yesterday, 12), 20_000_000],
        [at(today, 0), 20_000_000],
      ]);
      await usage.runJobs(new Date());
      const expected = dayMegabyteMonths(20_000_000 * MB) + dayMegabyteMonths(20_100_000 * MB) - 1000;
      expect(await getBilling()).toMatchObject({
        storageCredits: { available: 0 },
        estimate: { megabyteMonths: expected },
      });
      expect(provider.meterEvents.at(-1)?.megabyteMonths).toBe(expected);
    });

    it('meters delayed credit-only, subscribed and credit-only days in order without reusing the reserve', async () => {
      await seed(2_000_000);
      const before = addUtcDays(today, -3);
      env.BILLING_STARTS_AT = at(before, 0);
      await db
        .updateTable('storageCredits')
        .set({ createdAt: at(before, 0) })
        .where('userId', '=', userId)
        .execute();
      await store(userId, [
        [at(before, 12), 100_000],
        [at(dayBefore, 12), 100_000],
        [at(yesterday, 12), 100_000],
        [at(today, 0), 100_000],
      ]);
      await subscribeDirectly(userId, at(dayBefore, 0));
      await db
        .updateTable('billingSubscriptions')
        .set({ endedAt: at(yesterday, 0), status: BillingStatus.Inactive })
        .where('providerSubscriptionId', '=', `sub_${userId}`)
        .execute();
      await usage.runJobs(new Date());
      await usage.runJobs(new Date());
      const days = await db
        .selectFrom('storageCreditDays')
        .selectAll()
        .where('userId', '=', userId)
        .orderBy('day')
        .execute();
      expect(days.map((d) => !!d.usageRecordId)).toEqual([false, true, false]);
      expect(days.map((d) => toUtcDay(d.periodStart))).toEqual([before, dayBefore, yesterday]);
      const debits = await db
        .selectFrom('storageCreditDebits')
        .innerJoin('storageCreditDays', 'storageCreditDays.id', 'storageCreditDebits.dayId')
        .select('megabyteMonths')
        .orderBy('day')
        .execute();
      const amounts = debits.map((d) => Number(d.megabyteMonths));
      expect(amounts).toEqual([500_000, expect.any(Number), 500_000]);
      expect(amounts[1]).toBeGreaterThan(0);
      expect(amounts[1]).toBeLessThan(500_000);
    });

    it.each([
      [1_000_000, 201],
      [20_000_000, 403],
    ])(
      'reserves a departing family member’s %i MB against the owner’s remaining credits',
      async (megabytes, status) => {
        await seed(500_000);
        await usage.runJobs(new Date());
        const member = await testUtils.createUser('Member', 'member@example.org', 'member');
        await testUtils.setFeatureOverride(member.user.id, 'billing', true);
        await testUtils.createFamilyStay(member.user.id, userId, longAgo, new Date());
        await testUtils.setConnectionBillableBytes(member.connection.id, megabytes * MB);
        const session = `yucca-access-token=${member.session.accessToken}`;
        const { coveredUntil } = await getBilling(session);
        expect(!!coveredUntil).toBe(status === 201);
        await createRepository(session).expect(status);
        await createRepository().expect(status);
      },
    );

    it('leaves a small balance untouched until it can fund a new period', async () => {
      await seed(499_999);
      await usage.runJobs(new Date());
      expect(await getBilling().then(({ storageCredits }) => storageCredits)).toMatchObject({
        access: false,
        available: 499_999,
      });
      await createRepository().expect(403);
    });

    it('applies a recurring allowance before spending any credit', async () => {
      await seed(500_000);
      await entitle({ userId, freeGigabytes: 100 });
      await usage.runJobs(new Date());
      expect(await getBilling()).toMatchObject({ storageCredits: { available: 500_000 } });
    });

    it.each([
      [500_000, 0],
      [250_000, 150],
    ])('applies %i credits once to a subscriber and reports the same residual charge', async (amount, charge) => {
      await seed(amount);
      await subscribeDirectly(userId, at(yesterday, 0));
      await usage.runJobs(new Date());
      await usage.runJobs(new Date());
      const status = await getBilling();
      expect(status.storageCredits.available).toBe(0);
      expect(status.estimate.amount).toBe(charge);
      expect(provider.meterEvents).toHaveLength(1);
      expect(Math.round(provider.meterEvents[0].megabyteMonths * 0.0006)).toBe(charge);
      expect(await db.selectFrom('storageCreditDebits').selectAll().execute()).toHaveLength(1);
    });
  });

  describe('Discord storage offers', () => {
    const path = '/api/billing/storage-offers';
    const botPath = '/api/internal/discord/storage-offers';
    const discordUserId = '123456789012345678';
    const member = { discordUserId, roleIds: ['223456789012345678'] };
    const offer = {
      name: 'Internal reason',
      roleIds: member.roleIds,
      discordUserIds: [],
      freeGigabytes: 250,
      requiresSubscription: false,
      keepMinimum: false,
      endsAt: null,
      emailTemplate: 'thank_you',
    };
    const link = async (sessionCookie = cookie) => {
      const { body } = await request(app.getHttpServer())
        .post('/api/internal/discord/link-requests')
        .set('X-Internal-Secret', apiEnv.INTERNAL_SECRET)
        .send({ discordUserId, discordUsername: 'supporter' })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/api/discord/link-requests/${body.code}/confirm`)
        .set('Cookie', sessionCookie)
        .expect(204);
    };
    const create = async (overrides = {}) => {
      const { id } = await grant(path, { ...offer, ...overrides });
      return id;
    };
    const bot = async (id: string, action: 'preview' | 'claim', overrides = {}) => {
      const { body } = await request(app.getHttpServer())
        .post(`${botPath}/${id}/${action}`)
        .set('X-Internal-Secret', apiEnv.INTERNAL_SECRET)
        .send({ ...member, ...(action === 'claim' ? { expectedUserId: userId } : {}), ...overrides })
        .expect(200);
      return body as { status: string };
    };

    const edit = (id: string, changes: object, status = 200) =>
      admin()
        .put(`${path}/${id}`)
        .set('Cookie', adminCookie)
        .send({ ...offer, expectedRevision: 1, expectedClaimCount: 1, upgradeCount: 0, ...changes })
        .expect(status);

    it('issues one credit lot with its own expiry and never upgrades it into a recurring grant', async () => {
      const creditExpiresAt = future().toISOString();
      const id = await create({ isCredit: true, freeGigabytes: 12_000, creditExpiresAt });
      await link();
      expect(await bot(id, 'preview')).toMatchObject({ allowance: '12 TB-months of one-time storage credits' });
      const result = await Promise.all([bot(id, 'claim'), bot(id, 'claim')]);
      expect(result.map((r) => r.status).toSorted()).toEqual(['already_granted', 'claimed']);
      expect(await getBilling().then(({ storageCredits }) => storageCredits)).toMatchObject({
        available: 12_000_000,
        history: [{ source: 'offer', endsAt: creditExpiresAt }],
      });
      expect(await db.selectFrom('billingEntitlements').selectAll().execute()).toEqual([]);
      const claims = await admin().get(`${path}/${id}/claims`).set('Cookie', adminCookie).expect(200);
      expect(claims.body.claims).toMatchObject([
        { creditId: expect.any(String), freeGigabytes: 12_000, endsAt: creditExpiresAt },
      ]);
      await edit(id, { freeGigabytes: 100 }, 400);
      await edit(id, { isCredit: true, freeGigabytes: 13_000, creditExpiresAt });
      await sendDue();
      expect(email.send).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(email.send.mock.calls)).toContain('12 TB-months');
      expect(await getBilling()).toMatchObject({ storageCredits: { available: 12_000_000 } });
    });

    it('applies new terms only after the member confirms the latest revision', async () => {
      const id = await create();
      await link();
      expect(await bot(id, 'preview')).toMatchObject({ revision: 1 });
      await admin().put(`${path}/${id}`).send(offer).expect(401);
      const { body } = await edit(id, {
        expectedClaimCount: 0,
        freeGigabytes: 500,
        requiresSubscription: true,
        keepMinimum: true,
      });
      expect(body).toMatchObject({ revision: 2, claimCount: 0 });
      await edit(id, { expectedClaimCount: 0, freeGigabytes: 600 }, 409);
      expect(await bot(id, 'claim')).toEqual({ status: 'offer_changed' });
      expect(await bot(id, 'claim', { expectedRevision: 1 })).toEqual({ status: 'offer_changed' });
      expect(await bot(id, 'preview')).toMatchObject({ revision: 2, keepMinimum: true });
      expect(await bot(id, 'claim', { expectedRevision: 2 })).toEqual({ status: 'claimed' });
      expect(await db.selectFrom('billingEntitlements').selectAll().executeTakeFirstOrThrow()).toMatchObject({
        requiresSubscription: true,
        keepMinimum: true,
        freeGigabytes: 500,
      });
    });

    it('keeps claimed terms and queued messages separate from later edits and direct grants', async () => {
      const id = await create();
      await link();
      await bot(id, 'claim');
      const endsAt = future().toISOString();
      await edit(id, {
        freeGigabytes: 100,
        endsAt,
        emailTemplate: null,
        roleIds: [],
        discordUserIds: ['123456789012345679'],
      });
      expect(await bot(id, 'preview')).toEqual({ status: 'ineligible' });
      const { body } = await admin().get(`${path}/${id}/claims`).set('Cookie', adminCookie).expect(200);
      expect(body.claims[0]).toMatchObject({ freeGigabytes: 250, endsAt: null, requiresSubscription: false });
      expect(body.history).toHaveLength(1);
      expect(body.history[0]).toMatchObject({ freeGigabytes: 250, upgraded: 0, changedBy: 'admin' });
      const manual = await grant(grantPath(), {
        reason: 'Discord offer: Internal reason',
        endsAt: null,
        freeGigabytes: 50,
      });
      const list = await admin().get('/api/billing/entitlements').set('Cookie', adminCookie).expect(200);
      expect(list.body.entitlements).toEqual([expect.objectContaining({ id: manual.id })]);
      const personal = await admin().get(grantPath()).set('Cookie', adminCookie).expect(200);
      expect(personal.body.entitlements).toHaveLength(2);
      await sendDue();
      expect(email.send.mock.calls[0][0]).toMatchObject({ subject: 'Thank you for supporting FUTO Backups' });
      await sendDue();
      expect(email.send).toHaveBeenCalledTimes(1);
    });

    it('preserves prior daily allowances across multiple upgrades, even for late readings', async () => {
      const id = await create();
      await link();
      await bot(id, 'claim');
      await db.updateTable('billingEntitlements').set({ createdAt: longAgo }).where('userId', '=', userId).execute();
      const original = await db.selectFrom('storageOfferClaims').selectAll().executeTakeFirstOrThrow();
      await edit(id, { freeGigabytes: 500, upgradeCount: 1 });
      await edit(id, { freeGigabytes: 1000, expectedRevision: 2, upgradeCount: 1 });
      const byUser = await app.get(BillingEntitlementRepository).getGrants([userId]);
      const grants = byUser.get(userId)!.toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      expect(grants[0].revokedAt).toEqual(grants[1].createdAt);
      expect(grants[1].revokedAt).toEqual(grants[2].createdAt);
      expect(grants.map((g) => g.freeGigabytes)).toEqual([250, 500, 1000]);
      expect(entitlementAt(grants, at(yesterday, 12))?.freeGigabytes).toBe(250);
      expect(entitlementAt(grants, grants[1].createdAt)?.freeGigabytes).toBe(500);
      expect(entitlementAt(grants, new Date())?.freeGigabytes).toBe(1000);
      expect(await bot(id, 'claim', { expectedRevision: 3 })).toEqual({ status: 'already_granted' });
      const current = await db.selectFrom('storageOfferClaims').selectAll().executeTakeFirstOrThrow();
      expect(current.id).toEqual(original.id);
      expect(current.entitlementId).not.toEqual(original.entitlementId);
      const grantRepo = app.get(BillingEntitlementRepository);
      expect(await grantRepo.list()).toEqual([]);
      expect(await grantRepo.getForUser(userId)).toEqual([
        expect.objectContaining({ id: current.entitlementId, freeGigabytes: 1000 }),
      ]);
      await sendDue();
      expect(email.send).toHaveBeenCalledTimes(1);
      expect(email.send.mock.calls[0][1]).toMatchObject({ idempotencyKey: `storage-grant/${original.entitlementId}` });
      await admin()
        .post(`/api/billing/entitlements/${current.entitlementId}/revoke`)
        .set('Cookie', adminCookie)
        .expect(200);
      const revoked = await grantRepo.getGrants([userId]);
      expect(entitlementAt(revoked.get(userId)!, new Date())).toBeNull();
      expect(await bot(id, 'claim', { expectedRevision: 3 })).toEqual({ status: 'already_claimed' });
    });

    it('protects a larger earlier grant when later claimants get an extension and more storage', async () => {
      const id = await create({ freeGigabytes: 1000 });
      await link();
      await bot(id, 'claim');
      await edit(id, { freeGigabytes: 100, endsAt: future().toISOString() });
      const second = await testUtils.createUser('New member', 'new-member@example.org', 'new-member');
      const other = { discordUserId: '123456789012345679', expectedUserId: second.user.id, expectedRevision: 2 };
      await db
        .insertInto('discordLinks')
        .values({ userId: second.user.id, discordUserId: other.discordUserId, discordUsername: 'member' })
        .execute();
      expect(await bot(id, 'claim', other)).toEqual({ status: 'claimed' });
      const upgrade = { expectedRevision: 2, expectedClaimCount: 2, freeGigabytes: 500, upgradeCount: 1 };
      await edit(id, { ...upgrade, upgradeCount: 2 }, 409);
      await edit(id, upgrade);
      const { body } = await admin().get(`${path}/${id}/claims`).set('Cookie', adminCookie).expect(200);
      expect(body.claims).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ userId, freeGigabytes: 1000, endsAt: null }),
          expect.objectContaining({ userId: second.user.id, freeGigabytes: 500, endsAt: null }),
        ]),
      );
      expect(body.history).toHaveLength(2);
      await admin().delete(`/api/user/${second.user.id}`).set('Cookie', adminCookie).expect(204);
      const deleted = await db
        .selectFrom('storageOfferClaims')
        .selectAll()
        .where('discordUserId', '=', other.discordUserId)
        .executeTakeFirstOrThrow();
      expect(await db.selectFrom('storageOfferGrantHistory').selectAll().execute()).toEqual([]);
      expect(deleted).toMatchObject({
        userId: null,
        entitlementId: null,
        emailTemplate: null,
        emailDueAt: null,
      });
    });

    it('rejects unsafe batches and stale reviews without changing the offer', async () => {
      const id = await create();
      await link();
      await bot(id, 'claim');
      for (const change of [
        { freeGigabytes: 100 },
        { endsAt: future().toISOString() },
        { requiresSubscription: true, freeGigabytes: 500 },
        { roleIds: [] },
      ]) {
        await edit(id, { ...change, upgradeCount: 1 }, 400);
      }
      await edit(id, { freeGigabytes: 500, expectedClaimCount: 0 }, 409);
      const original = await db.selectFrom('billingEntitlements').selectAll().executeTakeFirstOrThrow();
      await admin().post(`/api/billing/entitlements/${original.id}/revoke`).set('Cookie', adminCookie).expect(200);
      await edit(id, { freeGigabytes: 500, upgradeCount: 1 }, 409);
      await edit(id, { freeGigabytes: 500 });
      await admin().post(`${path}/${id}/close`).set('Cookie', adminCookie).expect(204);
      await edit(id, { freeGigabytes: 600, expectedRevision: 2 }, 409);
      const { body } = await admin().get(`${path}/${id}/claims`).set('Cookie', adminCookie).expect(200);
      expect(body.claims[0]).toMatchObject({ freeGigabytes: 250, revokedAt: expect.any(String) });
    });

    it('protects staff and internal operations and validates the audience, dates and billing options', async () => {
      await admin().post(path).send(offer).expect(401);
      for (const invalid of [
        { roleIds: [] },
        { discordUserIds: ['abc'] },
        { keepMinimum: true },
        { freeGigabytes: null },
        { endsAt: longAgo.toISOString() },
      ]) {
        await admin()
          .post(path)
          .set('Cookie', adminCookie)
          .send({ ...offer, ...invalid })
          .expect(400);
      }
      const id = await create();
      await request(app.getHttpServer())
        .post(`${botPath}/${id}/claim`)
        .send({ ...member, expectedUserId: userId })
        .expect(401);
      await request(app.getHttpServer())
        .post(`${botPath}/${id}/claim`)
        .set('X-Internal-Secret', apiEnv.INTERNAL_SECRET)
        .send({ ...member, expectedUserId: userId, freeGigabytes: 999 })
        .expect(400);
      const { body } = await request(app.getHttpServer())
        .get(`${botPath}/${id}`)
        .set('X-Internal-Secret', apiEnv.INTERNAL_SECRET)
        .expect(200);
      expect(body).toMatchObject({ status: 'open', allowance: '250 GB of free storage' });
      expect(JSON.stringify(body)).not.toContain(offer.name);
      expect(body).not.toHaveProperty('roleIds');
      expect(body).not.toHaveProperty('discordUserIds');
    });

    it('requires an eligible member, a link and explicit confirmation of the same enabled account', async () => {
      const id = await create();
      expect(await bot(id, 'preview', { roleIds: [] })).toEqual({ status: 'ineligible' });
      expect(await bot(id, 'preview')).toEqual({ status: 'link_required' });
      await link();
      expect(await bot(id, 'preview')).toMatchObject({
        status: 'available',
        userId,
        account: 'ow•••@example.com',
      });
      expect(await bot(id, 'claim', { roleIds: [] })).toEqual({ status: 'ineligible' });
      const { user } = await testUtils.createUser('Other', 'other@example.com', 'other');
      await db
        .updateTable('discordLinks')
        .set({ userId: user.id })
        .where('discordUserId', '=', discordUserId)
        .execute();
      expect(await bot(id, 'claim')).toEqual({ status: 'link_changed' });
      await db.updateTable('users').set({ disabled: true }).where('id', '=', user.id).execute();
      expect(await bot(id, 'claim', { expectedUserId: user.id })).toEqual({ status: 'disabled' });
      expect(await db.selectFrom('billingEntitlements').selectAll().execute()).toHaveLength(0);
      expect(email.send).not.toHaveBeenCalled();
    });

    it('commits only one grant and email, including concurrent clicks, revocation and relinking either account', async () => {
      const id = await create();
      await link();
      const results = await Promise.all([bot(id, 'claim'), bot(id, 'claim')]);
      expect(results.map((r) => r.status).toSorted()).toEqual(['already_granted', 'claimed']);
      expect(email.send).not.toHaveBeenCalled();
      await Promise.all([sendDue(), sendDue()]);
      await sendDue();
      expect(email.send).toHaveBeenCalledTimes(1);
      expect(email.send.mock.calls[0][0]).toMatchObject({
        to: 'owner@example.com',
        subject: 'Thank you for supporting FUTO Backups',
      });
      expect(JSON.stringify(email.send.mock.calls[0][0])).not.toContain(offer.name);
      const repository = await testUtils.createRepository(userId);
      await testUtils.setConnectionBillableBytes(repository.connectionId, 123);
      const { body } = await admin().get(`${path}/${id}/claims`).set('Cookie', adminCookie).expect(200);
      expect(body.claims).toEqual([
        expect.objectContaining({ userId, discordUserId, storedBytes: 123, revokedAt: null }),
      ]);
      const { body: list } = await admin().get(path).set('Cookie', adminCookie).expect(200);
      expect(list.offers[0]).toMatchObject({ id, claimCount: 1 });
      await admin()
        .post(`/api/billing/entitlements/${body.claims[0].entitlementId}/revoke`)
        .set('Cookie', adminCookie)
        .expect(200);
      expect(await bot(id, 'claim')).toMatchObject({ status: 'already_claimed' });
      const { user } = await testUtils.createUser('Other', 'other@example.com', 'other');
      await db
        .updateTable('discordLinks')
        .set({ userId: user.id })
        .where('discordUserId', '=', discordUserId)
        .execute();
      expect(await bot(id, 'claim', { expectedUserId: user.id })).toMatchObject({ status: 'already_claimed' });
      const otherId = '123456789012345679';
      await db.insertInto('discordLinks').values({ userId, discordUserId: otherId, discordUsername: 'new' }).execute();
      expect(await bot(id, 'claim', { discordUserId: otherId })).toMatchObject({ status: 'already_claimed' });
      expect(await db.selectFrom('billingEntitlements').selectAll().execute()).toHaveLength(1);
      expect(email.send).toHaveBeenCalledTimes(1);
    });

    it.each([true, false])(
      'grants the listed individual the precise terms and preserves them on close (keepMinimum %s)',
      async (keepMinimum) => {
        const endsAt = future();
        const id = await create({
          roleIds: [],
          discordUserIds: [discordUserId],
          requiresSubscription: true,
          keepMinimum,
          endsAt: endsAt.toISOString(),
          emailTemplate: null,
        });
        await link();
        expect(await bot(id, 'claim', { roleIds: [] })).toEqual({ status: 'claimed' });
        await admin().post(`${path}/${id}/close`).set('Cookie', adminCookie).expect(204);
        expect(await bot(id, 'claim')).toMatchObject({ status: 'closed' });
        expect(await db.selectFrom('billingEntitlements').selectAll().executeTakeFirstOrThrow()).toMatchObject({
          userId,
          freeGigabytes: 250,
          requiresSubscription: true,
          keepMinimum,
          endsAt,
          revokedAt: null,
        });
        await sendDue();
        expect(email.send).not.toHaveBeenCalled();
      },
    );

    it('keeps the Discord claim after account deletion and blocks a second claim on a new account', async () => {
      const id = await create();
      await link();
      expect(await bot(id, 'claim')).toEqual({ status: 'claimed' });
      await admin().delete(`/api/user/${userId}`).set('Cookie', adminCookie).expect(204);
      const { body: history } = await admin().get(`${path}/${id}/claims`).set('Cookie', adminCookie).expect(200);
      expect(history.claims).toEqual([
        {
          discordUserId,
          claimedAt: expect.any(String),
          userId: null,
          email: null,
          entitlementId: null,
          creditId: null,
          endsAt: null,
          requiresSubscription: null,
          keepMinimum: null,
          freeGigabytes: null,
          revokedAt: null,
          storedBytes: null,
        },
      ]);
      const { body: list } = await admin().get(path).set('Cookie', adminCookie).expect(200);
      expect(list.offers[0]).toMatchObject({ id, claimCount: 1 });
      const { user, session } = await testUtils.createUser('Replacement', 'replacement@example.com', 'replacement');
      await link(`yucca-access-token=${session.accessToken}`);
      expect(await bot(id, 'preview')).toEqual({ status: 'already_claimed' });
      expect(await bot(id, 'claim', { expectedUserId: user.id })).toEqual({ status: 'already_claimed' });
      expect(await db.selectFrom('billingEntitlements').selectAll().execute()).toHaveLength(0);
      await sendDue();
      expect(email.send).not.toHaveBeenCalled();
    });

    it('does not email recipients whose grants were revoked while waiting', async () => {
      const id = await create();
      await link();
      expect(await bot(id, 'claim')).toEqual({ status: 'claimed' });
      const grant = await db.selectFrom('billingEntitlements').select('id').executeTakeFirstOrThrow();
      await admin().post(`/api/billing/entitlements/${grant.id}/revoke`).set('Cookie', adminCookie).expect(200);
      await sendDue();
      expect(email.send).not.toHaveBeenCalled();
    });

    it('keeps recipients and queued emails matched through a bulk upgrade without occupying the API email sender', async () => {
      const id = await create();
      const recipients = Array.from({ length: 52 }, (_, index) => ({
        id: crypto.randomUUID(),
        sub: `supporter-${index}`,
        name: 'Supporter',
        email: `supporter-${index}@example.org`,
      }));
      const links = recipients.map(({ id }, index) => ({
        userId: id,
        discordUserId: String(123_456_789_012_345_000n + BigInt(index)),
        discordUsername: 'supporter',
      }));
      await db.insertInto('users').values(recipients).execute();
      await db.insertInto('discordLinks').values(links).execute();
      const service = app.get(StorageOfferService);
      const results = await Promise.all(
        links.map((user) =>
          service.claim(id, {
            roleIds: member.roleIds,
            discordUserId: user.discordUserId,
            expectedUserId: user.userId,
          }),
        ),
      );
      expect(results.every((result) => result.status === 'claimed')).toBe(true);
      expect(email.send).not.toHaveBeenCalled();
      await edit(id, { freeGigabytes: 500, expectedClaimCount: links.length, upgradeCount: links.length });
      const upgraded = await db
        .selectFrom('storageOfferClaims as c')
        .innerJoin('billingEntitlements as g', 'g.id', 'c.entitlementId')
        .where('c.offerId', '=', id)
        .whereRef('c.userId', '=', 'g.userId')
        .where('g.revokedAt', 'is', null)
        .where('g.freeGigabytes', '=', 500)
        .select('c.id')
        .execute();
      expect(upgraded).toHaveLength(links.length);
      await grant(grantPath(), {
        reason: 'separate manual grant',
        freeGigabytes: 50,
        endsAt: null,
        emailTemplate: 'generic',
      });
      expect(email.send).toHaveBeenCalledTimes(1);
      expect(email.send.mock.calls[0][0].to).toBe('owner@example.com');
      await sendDue();
      expect(email.send).toHaveBeenCalledTimes(51);
      await sendDue();
      expect(new Set(email.send.mock.calls.map(([message]) => message.to)).size).toBe(53);
      expect(email.send).toHaveBeenCalledTimes(53);
    });

    it('rechecks expiry and keeps a successful claim when notification fails', async () => {
      const id = await create({ emailTemplate: 'generic' });
      await link();
      expect(await bot(id, 'preview')).toMatchObject({ status: 'available' });
      await db.updateTable('storageOffers').set({ endsAt: longAgo }).where('id', '=', id).execute();
      expect(await bot(id, 'claim')).toMatchObject({ status: 'closed' });
      email.send.mockRejectedValueOnce(new Error('Email unavailable'));
      const other = await create({ emailTemplate: 'generic' });
      expect(await bot(other, 'claim')).toMatchObject({ status: 'claimed' });
      await sendDue();
      expect(await bot(other, 'claim')).toMatchObject({ status: 'already_granted' });
      await sendDue();
      expect(email.send).toHaveBeenCalledTimes(1);
      await db.updateTable('storageOfferClaims').set({ emailDueAt: longAgo }).where('offerId', '=', other).execute();
      await sendDue();
      await sendDue();
      expect(email.send).toHaveBeenCalledTimes(2);
      expect(email.send.mock.calls[1][1]?.idempotencyKey).toBe(email.send.mock.calls[0][1]?.idempotencyKey);
    });
  });

  describe('usage', () => {
    const storeTwoDays = (id: string) =>
      store(id, [
        [at(dayBefore, 12), 1000],
        [at(yesterday, 12), 1000],
        [at(today, 0), 1000],
      ]);

    beforeEach(async () => {
      await subscribeDirectly(userId, at(yesterday, 0));
    });

    it.each([true, false])('applies the grant when checkout spans noon UTC (keepMinimum: %s)', async (keepMinimum) => {
      const startedAt = new Date(`${yesterday}T11:58:00Z`);
      const { id } = await db
        .updateTable('billingSubscriptions')
        .set({ startedAt, currentPeriodStart: startedAt })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('billingStatusChanges')
        .values([
          {
            billingSubscriptionId: id,
            fromStatus: null,
            toStatus: BillingStatus.New,
            changedAt: startedAt,
            reason: 'checkout',
          },
          {
            billingSubscriptionId: id,
            fromStatus: BillingStatus.New,
            toStatus: BillingStatus.Active,
            changedAt: new Date(`${yesterday}T12:02:00Z`),
            reason: 'confirmed',
          },
        ])
        .execute();
      env.BILLING_MINIMUM_MEGABYTE_MONTHS = 500_000;
      env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = 300;
      await entitle({ userId, freeGigabytes: 2, requiresSubscription: true, keepMinimum });
      await storeTwoDays(userId);
      await usage.runJobs(new Date());
      expect(await usageRecord(userId)).toMatchObject({ entitled: !keepMinimum, megabyteMonths: 0 });
      expect(provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths)).toEqual([keepMinimum ? 500_000 : 0]);
    });

    it('keeps the first day free for late readings when the initial sync is after noon and the account later pauses', async () => {
      const startedAt = at(dayBefore, 11);
      const { id } = await db
        .updateTable('billingSubscriptions')
        .set({ startedAt, currentPeriodStart: startedAt, status: BillingStatus.Inactive })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('billingStatusChanges')
        .values([
          {
            billingSubscriptionId: id,
            fromStatus: null,
            toStatus: BillingStatus.Active,
            changedAt: at(dayBefore, 13),
            reason: 'first sync',
          },
          {
            billingSubscriptionId: id,
            fromStatus: BillingStatus.Active,
            toStatus: BillingStatus.Inactive,
            changedAt: at(yesterday, 9),
            reason: 'paused',
          },
        ])
        .execute();
      await entitle({ userId, freeGigabytes: 2, requiresSubscription: true });
      await storeTwoDays(userId);
      await usage.runJobs(new Date());
      expect(await usageRecord(userId, dayBefore)).toMatchObject({ entitled: true, megabyteMonths: 0 });
      expect(await usageRecord(userId, yesterday)).toMatchObject({ entitled: false, megabyteMonths: 33 });
    });

    it.each([true, false])(
      'uses historical subscription status for late readings (keepMinimum: %s)',
      async (keepMinimum) => {
        const first = addUtcDays(today, -3);
        const { id } = await db
          .updateTable('billingSubscriptions')
          .set({ startedAt: at(first, 0), currentPeriodStart: at(first, 0) })
          .returning('id')
          .executeTakeFirstOrThrow();
        await db
          .insertInto('billingStatusChanges')
          .values([
            {
              billingSubscriptionId: id,
              fromStatus: null,
              toStatus: BillingStatus.Active,
              changedAt: at(first, 0),
              reason: 'started',
            },
            {
              billingSubscriptionId: id,
              fromStatus: BillingStatus.Active,
              toStatus: BillingStatus.Inactive,
              changedAt: at(dayBefore, 0),
              reason: 'paused',
            },
            {
              billingSubscriptionId: id,
              fromStatus: BillingStatus.Inactive,
              toStatus: BillingStatus.Active,
              changedAt: at(yesterday, 0),
              reason: 'recovered',
            },
          ])
          .execute();
        await entitle({ userId, freeGigabytes: 2, requiresSubscription: true, keepMinimum });
        await store(userId, [
          [at(first, 12), 1000],
          [at(dayBefore, 12), 1000],
          [at(yesterday, 12), 1000],
          [at(today, 0), 1000],
        ]);
        await usage.runJobs(new Date());
        expect(await usageRecord(userId, first)).toMatchObject({ entitled: !keepMinimum, megabyteMonths: 0 });
        expect(await usageRecord(userId, dayBefore)).toMatchObject({ entitled: false, megabyteMonths: 33 });
        expect(await usageRecord(userId, yesterday)).toMatchObject({ entitled: !keepMinimum, megabyteMonths: 0 });
      },
    );

    it('records entitled days as free', async () => {
      await entitle({ userId });
      await store(userId, [
        [at(yesterday, 12), 1000],
        [at(today, 0), 1000],
      ]);

      await usage.runJobs(new Date());

      expect(await usageRecord(userId)).toEqual({ billableBytes: 1000 * MB, entitled: true, megabyteMonths: 0 });
    });

    it('waives the minimum when a subscription unlocks the larger allowance', async () => {
      env.BILLING_MINIMUM_MEGABYTE_MONTHS = 125_952;
      env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = 300;
      await entitle({ userId, freeGigabytes: 1 });
      await entitle({ userId, freeGigabytes: 2, requiresSubscription: true });
      await store(userId, [
        [at(yesterday, 12), 2000],
        [at(today, 0), 2000],
      ]);

      await usage.runJobs(new Date());

      expect(await usageRecord(userId)).toEqual({ billableBytes: 2000 * MB, entitled: true, megabyteMonths: 0 });
      expect(provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths)).toEqual([0]);
    });

    it.each([
      [0, 0, 300],
      [100_000, 0, 300],
      [600_000, 16_427, 300],
      [30_537_500, 1_000_000, 600],
    ])('keeps the base price and subtracts the bonus from a daily peak of %i MB', async (peak, metered, amount) => {
      env.BILLING_MINIMUM_MEGABYTE_MONTHS = 500_000;
      env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = 300;
      await entitle({ userId, freeGigabytes: 100, requiresSubscription: true, keepMinimum: true });
      await store(userId, [
        [at(yesterday, 12), peak],
        [at(today, 0), peak],
      ]);

      await usage.runJobs(new Date());

      expect(await usageRecord(userId)).toEqual({ billableBytes: peak * MB, entitled: false, megabyteMonths: metered });
      expect(provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths)).toEqual([Math.max(500_000, metered)]);
      expect(await getBilling()).toMatchObject({ estimate: { amount } });
    });

    it('does not take away a smaller waiver when the payer gets a larger base-plan bonus', async () => {
      env.BILLING_MINIMUM_MEGABYTE_MONTHS = 500_000;
      env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = 300;
      await entitle({ userId, freeGigabytes: 50 });
      await entitle({ userId, freeGigabytes: 100, requiresSubscription: true, keepMinimum: true });
      await storeTwoDays(userId);
      await usage.runJobs(new Date());
      expect(await getBilling()).toMatchObject({
        estimate: { amount: 0 },
        subscriptionEntitlement: { minimumWaivedGigabytes: 50 },
      });
    });

    it('waives the minimum at the quota and keeps the original daily peak', async () => {
      env.BILLING_MINIMUM_MEGABYTE_MONTHS = 125_952;
      env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = 300;
      await entitle({ userId, freeGigabytes: 1 });
      await storeTwoDays(userId);

      await usage.runJobs(new Date());

      expect(await usageRecord(userId)).toEqual({ billableBytes: 1000 * MB, entitled: true, megabyteMonths: 0 });
      expect(provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths)).toEqual([0]);
      expect(await getBilling()).toMatchObject({ estimate: { amount: 0 } });
    });

    it('applies the normal minimum when a subscriber exceeds the allowance', async () => {
      env.BILLING_MINIMUM_MEGABYTE_MONTHS = 100;
      await entitle({ userId, freeGigabytes: 1 });
      await store(userId, [
        [at(yesterday, 12), 2000],
        [at(today, 0), 1000],
      ]);

      await usage.runJobs(new Date());

      expect(await usageRecord(userId)).toEqual({ billableBytes: 2000 * MB, entitled: false, megabyteMonths: 33 });
      expect(provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths)).toEqual([100]);
    });

    it('records days as before without an entitlement', async () => {
      await store(userId, [
        [at(yesterday, 12), 1000],
        [at(today, 0), 1000],
      ]);

      await usage.runJobs(new Date());

      expect(await usageRecord(userId)).toEqual({ billableBytes: 1000 * MB, entitled: false, megabyteMonths: 33 });
    });

    it('charges nothing, not even the period minimum, for a period that is entitled every day', async () => {
      env.BILLING_MINIMUM_MEGABYTE_MONTHS = 100;
      await entitle({ userId });
      await store(userId, [
        [at(yesterday, 12), 1000],
        [at(today, 0), 1000],
      ]);

      await usage.runJobs(new Date());

      expect(provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths)).toEqual([0]);
      expect(await getBilling()).toMatchObject({ estimate: { megabyteMonths: 0, amount: 0 } });
    });

    it('still charges the period minimum without an entitlement', async () => {
      env.BILLING_MINIMUM_MEGABYTE_MONTHS = 100;
      await store(userId, [
        [at(yesterday, 12), 1000],
        [at(today, 0), 1000],
      ]);

      await usage.runJobs(new Date());

      expect(provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths)).toEqual([100]);
    });

    it.each([
      ['revoked', { revokedAt: at(dayBefore, 6), revokedBy: 'test-admin' }],
      ['ended', { endsAt: at(dayBefore, 6) }],
    ])('bills again from the day after an entitlement is %s', async (_, end) => {
      await db.deleteFrom('billingSubscriptions').execute();
      await db.deleteFrom('billingCustomers').execute();
      await subscribeDirectly(userId, at(dayBefore, 0));
      await entitle({ userId, ...end });
      await storeTwoDays(userId);

      await usage.runJobs(new Date());

      expect(await usageRecord(userId, dayBefore)).toEqual({
        billableBytes: 1000 * MB,
        entitled: true,
        megabyteMonths: 0,
      });
      expect(await usageRecord(userId, yesterday)).toEqual({
        billableBytes: 1000 * MB,
        entitled: false,
        megabyteMonths: 33,
      });
    });

    describe('for a family', () => {
      let memberId: string;

      beforeEach(async () => {
        const member = await testUtils.createUser('Member', 'member@example.com', 'member');
        memberId = member.user.id;
        await testUtils.createFamilyStay(memberId, userId, longAgo);
      });

      it("subtracts the owner's quota once from the family peak and ignores the member's grant", async () => {
        await entitle({ userId, freeGigabytes: 1 });
        await entitle({ userId: memberId, freeGigabytes: 10 });
        await storeTwoDays(userId);
        await storeTwoDays(memberId);

        await usage.runJobs(new Date());

        expect(await usageRecord(userId)).toEqual({ billableBytes: 2000 * MB, entitled: false, megabyteMonths: 33 });
        expect(provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths)).toEqual([33]);
      });

      it("makes the whole family's storage free for an entitled owner", async () => {
        await entitle({ userId });
        await store(userId, [
          [at(yesterday, 12), 1000],
          [at(today, 0), 1000],
        ]);
        await store(memberId, [
          [at(yesterday, 12), 1000],
          [at(today, 0), 1000],
        ]);

        await usage.runJobs(new Date());

        expect(await usageRecord(userId)).toEqual({ billableBytes: 2000 * MB, entitled: true, megabyteMonths: 0 });
      });

      it('charges the base price once for a family with a bonus, even if a member still has a subscription', async () => {
        env.BILLING_MINIMUM_MEGABYTE_MONTHS = 500_000;
        env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = 300;
        await entitle({ userId, freeGigabytes: 100, requiresSubscription: true, keepMinimum: true });
        await subscribeDirectly(memberId, at(yesterday, 0));
        await storeTwoDays(memberId);
        await usage.runJobs(new Date());
        expect(await usageRecord(userId)).toMatchObject({ billableBytes: 1000 * MB, entitled: false });
        expect(await usageRecord(memberId)).toMatchObject({ billableBytes: 0, entitled: true });
        expect(provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths).toSorted()).toEqual([0, 500_000]);
      });

      it("does not bill a member's own subscription while the owner is entitled", async () => {
        env.BILLING_MINIMUM_MEGABYTE_MONTHS = 125_952;
        env.BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE = 300;
        await db.deleteFrom('billingSubscriptions').execute();
        await db.deleteFrom('billingCustomers').execute();
        await entitle({ userId });
        await subscribeDirectly(memberId, at(yesterday, 0));
        await store(memberId, [
          [at(yesterday, 12), 1000],
          [at(today, 0), 1000],
        ]);

        await usage.runJobs(new Date());

        expect(await usageRecord(memberId)).toEqual({ billableBytes: 0, entitled: true, megabyteMonths: 0 });
        expect(provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths)).toEqual([0]);
      });

      it('waits for a delayed former family cluster before recording the departing subscriber’s day', async () => {
        await db.deleteFrom('billingSubscriptions').execute();
        await db.deleteFrom('billingCustomers').execute();
        await db
          .updateTable('billingAccountMemberHistory')
          .set({ leftAt: at(yesterday, 7) })
          .where('userId', '=', memberId)
          .execute();
        await entitle({ userId, freeGigabytes: 1 });
        await subscribeDirectly(memberId, at(yesterday, 8));
        await storeTwoDays(memberId);
        await store(userId, [[at(yesterday, 1), 0]], 'late');

        await usage.runJobs(new Date());
        expect(await usageRecord(memberId)).toBeUndefined();
        expect(provider.meterEvents).toHaveLength(0);

        await store(
          userId,
          [
            [at(yesterday, 10), 1000],
            [at(today, 0), 1000],
          ],
          'late',
        );
        await usage.runJobs(new Date());
        expect(await usageRecord(memberId)).toEqual({ billableBytes: 1000 * MB, entitled: false, megabyteMonths: 33 });
        expect(provider.meterEvents.map(({ megabyteMonths }) => megabyteMonths)).toEqual([33]);
      });

      it.each([1, 2])(
        'checks a former owner’s %i GB allowance against the whole family on the day a member subscribes',
        async (freeGigabytes) => {
          await db.deleteFrom('billingSubscriptions').execute();
          await db.deleteFrom('billingCustomers').execute();
          await db
            .updateTable('billingAccountMemberHistory')
            .set({ leftAt: at(yesterday, 7) })
            .where('userId', '=', memberId)
            .execute();
          await entitle({ userId, freeGigabytes });
          await subscribeDirectly(memberId, at(yesterday, 8));
          await storeTwoDays(userId);
          await storeTwoDays(memberId);
          await usage.runJobs(new Date());
          expect(await usageRecord(memberId)).toMatchObject(
            freeGigabytes === 1
              ? { billableBytes: 1000 * MB, entitled: false, megabyteMonths: 33 }
              : { billableBytes: 0, entitled: true },
          );
        },
      );

      it("does not divert a member's usage to an unsubscribed owner with a conditional grant", async () => {
        await db.deleteFrom('billingSubscriptions').execute();
        await db.deleteFrom('billingCustomers').execute();
        await entitle({ userId, requiresSubscription: true });
        await subscribeDirectly(memberId, at(yesterday, 0));
        await storeTwoDays(memberId);

        await usage.runJobs(new Date());

        expect(await usageRecord(memberId)).toEqual({ billableBytes: 1000 * MB, entitled: false, megabyteMonths: 33 });
      });

      it("bills a member's own subscription when the owner is neither paying nor entitled", async () => {
        await db.deleteFrom('billingSubscriptions').execute();
        await db.deleteFrom('billingCustomers').execute();
        await subscribeDirectly(memberId, at(yesterday, 0));
        await store(memberId, [
          [at(yesterday, 12), 1000],
          [at(today, 0), 1000],
        ]);

        await usage.runJobs(new Date());

        expect(await usageRecord(memberId)).toMatchObject({ billableBytes: 1000 * MB, megabyteMonths: 33 });
      });
    });
  });

  describe('backups', () => {
    beforeEach(() => {
      env.BILLING_STARTS_AT = longAgo;
    });

    it('only adds bonus storage to a subscribed plan and includes the base storage in the limit', async () => {
      env.BILLING_MINIMUM_MEGABYTE_MONTHS = 500_000;
      const path = `/api/user/${userId}/billing/entitlements`;
      const bonus = {
        freeGigabytes: 100,
        requiresSubscription: true,
        keepMinimum: true,
        endsAt: null,
        reason: 'Support',
      };
      expect(await grant(path, bonus)).toMatchObject(bonus);
      await createRepository().expect(403);
      expect(await getBilling()).toMatchObject({
        entitlement: null,
        subscriptionEntitlement: { active: false, keepMinimum: true },
      });
      await subscribeDirectly(userId, at(yesterday, 0));
      const {
        body: { repository },
      } = await createRepository().expect(201);
      await testUtils.setConnectionBillableBytes(repository.connectionId, 600_000 * MB);
      expect(await getBilling()).toMatchObject({
        subscriptionEntitlement: { active: true, keepMinimum: true, overQuota: false },
      });
      await db
        .updateTable('connectionMetrics')
        .set({ billableBytes: 600_000 * MB + 1 })
        .where('connectionId', '=', repository.connectionId)
        .execute();
      expect(await getBilling()).toMatchObject({ subscriptionEntitlement: { overQuota: true } });
      await db
        .updateTable('billingSubscriptions')
        .set({ status: BillingStatus.Inactive, endedAt: new Date() })
        .execute();
      await createRepository().expect(403);
    });

    it('requires an active subscription for a conditional allowance and keeps the smaller free grant', async () => {
      const path = `/api/user/${userId}/billing/entitlements`;
      const conditional = { freeGigabytes: 250, requiresSubscription: true, endsAt: null, reason: 'Contributor' };
      expect(await grant(path, conditional)).toMatchObject(conditional);
      await createRepository().expect(403);
      expect(await getBilling()).toMatchObject({
        entitlement: null,
        subscriptionEntitlement: { active: false, freeGigabytes: 250 },
      });
      const { body: before } = await admin().get(path).set('Cookie', adminCookie).expect(200);
      expect(before.current).toBeNull();

      const unconditional = await grant(path, { freeGigabytes: 50, endsAt: null, reason: 'Support' });
      expect(unconditional).toMatchObject({ requiresSubscription: false });
      const {
        body: { repository },
      } = await createRepository().expect(201);
      const access = () =>
        request(app.getHttpServer()).post(`/api/repository/${repository.id}/restic`).set('Cookie', cookie);
      await testUtils.setConnectionBillableBytes(repository.connectionId, 100_000 * MB);
      await access().expect(403);

      await subscribeDirectly(userId, at(yesterday, 0));
      await access().expect(201);
      expect(await getBilling()).toMatchObject({
        entitlement: null,
        storageAllowance: { freeGigabytes: 50, overQuota: true },
        subscriptionEntitlement: { active: true, freeGigabytes: 250, overQuota: false },
      });
      const { body: after } = await admin().get(path).set('Cookie', adminCookie).expect(200);
      expect(after.current).toMatchObject({
        freeGigabytes: 250,
        requiresSubscription: true,
      });

      await db
        .updateTable('billingSubscriptions')
        .set({ status: BillingStatus.Inactive, endedAt: new Date() })
        .execute();
      await access().expect(403);
      expect(await getBilling()).toMatchObject({ subscriptionEntitlement: { active: false } });
      await db
        .updateTable('connectionMetrics')
        .set({ billableBytes: 50_000 * MB })
        .where('connectionId', '=', repository.connectionId)
        .execute();
      await access().expect(201);
    });

    it('checks the family owner for a subscription-required unlimited domain grant', async () => {
      await grant('/api/billing/entitlements/domains', {
        domain: 'example.com',
        requiresSubscription: true,
        endsAt: null,
        reason: 'Partner',
      });
      const member = await testUtils.createUser('Member', 'member@example.org', 'member');
      await testUtils.setFeatureOverride(member.user.id, 'billing', true);
      await testUtils.joinFamily(member.user.id, userId);
      const session = `yucca-access-token=${member.session.accessToken}`;
      await createRepository(session).expect(403);
      expect(await getBilling(session)).toMatchObject({
        payer: { backupsAllowed: false },
        entitlement: null,
        subscriptionEntitlement: { active: false },
      });

      await subscribeDirectly(userId, at(yesterday, 0));
      await createRepository(session).expect(201);
      expect(await getBilling(session)).toMatchObject({
        payer: { backupsAllowed: true },
        subscriptionEntitlement: { active: true },
      });
    });

    it.each([true, false])(
      'only reports full coverage to older apps within quota (subscribed: %s)',
      async (subscribed) => {
        await entitle({ userId, freeGigabytes: 1 });
        if (subscribed) {
          await subscribeDirectly(userId, at(yesterday, 0));
        }
        const {
          body: { repository },
        } = await createRepository().expect(201);
        await testUtils.setConnectionBillableBytes(repository.connectionId, 0);
        for (const delta of [-1, 0, 1]) {
          await db
            .updateTable('connectionMetrics')
            .set({ billableBytes: 1000 * MB + delta })
            .where('connectionId', '=', repository.connectionId)
            .execute();
          expect(await getBilling()).toMatchObject({
            entitlement: delta > 0 ? null : { endsAt: null },
            storageAllowance: { freeGigabytes: 1, overQuota: delta > 0 },
          });
        }
      },
    );

    it('grants a quota to one account and checks metered usage before issuing access', async () => {
      const path = `/api/user/${userId}/billing/entitlements`;
      const grantBody = { endsAt: null, freeGigabytes: 100, reason: 'Discord support' };
      const created = await grant(path, grantBody);
      expect(created).toMatchObject({ ...grantBody, userId });
      const other = await testUtils.createUser('Other', 'other@example.com', 'other');
      await testUtils.setFeatureOverride(other.user.id, 'billing', true);
      await createRepository(`yucca-access-token=${other.session.accessToken}`).expect(403);

      const {
        body: { repository },
      } = await createRepository().expect(201);
      const access = () =>
        request(app.getHttpServer()).post(`/api/repository/${repository.id}/restic`).set('Cookie', cookie);
      await testUtils.setConnectionBillableBytes(repository.connectionId, 100_000 * MB);
      await access().expect(201);
      expect(await getBilling()).toMatchObject({ status: null, entitlement: { freeGigabytes: 100, overQuota: false } });
      expect(await db.selectFrom('billingCustomers').select('id').where('userId', '=', userId).execute()).toEqual([]);

      await db
        .updateTable('connectionMetrics')
        .set({ billableBytes: 100_000 * MB + 1 })
        .where('connectionId', '=', repository.connectionId)
        .execute();
      await access().expect(403);
      await createRepository().expect(403);
      expect(await getBilling()).toMatchObject({
        entitlement: null,
        storageAllowance: { freeGigabytes: 100, overQuota: true },
      });

      const { body } = await admin().get(path).set('Cookie', adminCookie).expect(200);
      expect(body.current).toEqual({ endsAt: null, freeGigabytes: 100, overQuota: true });
      expect(body.entitlements).toEqual([expect.objectContaining({ ...grantBody, id: created.id })]);

      await subscribeDirectly(userId, at(yesterday, 0));
      await access().expect(201);
    });

    it("shows the payer's allowance and keeps the member's personal grants separate in admin", async () => {
      const member = await testUtils.createUser('Member', 'member@example.org', 'member');
      await entitle({ userId, freeGigabytes: 100 });
      const personal = await entitle({ userId: member.user.id, freeGigabytes: 500 });
      await testUtils.joinFamily(member.user.id, userId);
      await testUtils.setConnectionBillableBytes(member.connection.id, 101_000 * MB);
      const { body } = await admin()
        .get(`/api/user/${member.user.id}/billing/entitlements`)
        .set('Cookie', adminCookie)
        .expect(200);
      expect(body).toMatchObject({
        familyOwnerId: userId,
        current: { freeGigabytes: 100, overQuota: true },
        entitlements: [{ id: personal.id, freeGigabytes: 500 }],
      });
    });

    it.each([500, 800])(
      'shares one former family allowance across same-day departures (%i MB each)',
      async (megabytes) => {
        await entitle({ userId, freeGigabytes: 1 });
        const sessions: string[] = [];
        for (const name of ['first', 'second']) {
          const member = await testUtils.createUser(name, `${name}@example.org`, name);
          await testUtils.setFeatureOverride(member.user.id, 'billing', true);
          await testUtils.createFamilyStay(member.user.id, userId, longAgo, new Date());
          await testUtils.setConnectionBillableBytes(member.connection.id, megabytes * MB);
          sessions.push(`yucca-access-token=${member.session.accessToken}`);
        }
        for (const session of sessions) {
          await createRepository(session).expect(megabytes === 500 ? 201 : 403);
          expect(await getBilling(session)).toMatchObject({
            coveredUntil: megabytes === 500 ? expect.any(String) : null,
          });
        }
      },
    );

    it('includes the departing member when checking same-day access to a former family allowance', async () => {
      await entitle({ userId, freeGigabytes: 1 });
      const member = await testUtils.createUser('Member', 'member@example.org', 'member');
      await testUtils.setFeatureOverride(member.user.id, 'billing', true);
      await testUtils.createFamilyStay(member.user.id, userId, longAgo, new Date());
      const session = `yucca-access-token=${member.session.accessToken}`;
      await testUtils.setConnectionBillableBytes(member.connection.id, 1001 * MB);
      await createRepository(session).expect(403);
      expect(await getBilling(session)).toMatchObject({ coveredUntil: null });
    });

    it('shares a single allowance across the family and restores unlimited domain coverage', async () => {
      await entitle({ userId, freeGigabytes: 1 });
      const member = await testUtils.createUser('Member', 'member@example.org', 'member');
      await testUtils.setFeatureOverride(member.user.id, 'billing', true);
      await testUtils.joinFamily(member.user.id, userId);
      const session = `yucca-access-token=${member.session.accessToken}`;
      await testUtils.setConnectionBillableBytes(member.connection.id, 1001 * MB);
      await createRepository(session).expect(403);
      await createRepository().expect(403);
      expect(await getBilling(session)).toMatchObject({
        payer: { backupsAllowed: false },
        entitlement: null,
        storageAllowance: { overQuota: true },
      });

      const unlimited = await grant('/api/billing/entitlements/domains', {
        domain: 'example.com',
        endsAt: null,
        reason: 'Staff',
      });
      await createRepository(session).expect(201);
      await admin().post(`/api/billing/entitlements/${unlimited.id}/revoke`).set('Cookie', adminCookie).expect(200);
      await createRepository(session).expect(403);
    });

    it('allows backups without a subscription for an entitled user', async () => {
      await entitle({ userId });

      await createRepository().expect(201);
    });

    it('refuses backups without a subscription or an entitlement', async () => {
      const { body } = await createRepository().expect(403);

      expect(body.message).toBe('Subscribe on the billing page to start backing up.');
    });

    it('refuses backups once the entitlement is revoked', async () => {
      const entitlement = await grant(`/api/user/${userId}/billing/entitlements`, { endsAt: null, reason: 'Trial' });
      await createRepository().expect(201);

      await admin().post(`/api/billing/entitlements/${entitlement.id}/revoke`).set('Cookie', adminCookie).expect(200);

      await createRepository().expect(403);
    });

    it('refuses backups once the entitlement has ended', async () => {
      await entitle({ userId, endsAt: new Date(Date.now() - 1000) });

      await createRepository().expect(403);
    });

    it("allows a family member's backups while the owner is entitled", async () => {
      await entitle({ userId });
      const member = await testUtils.createUser('Member', 'member@example.com', 'member');
      const memberCookie = `yucca-access-token=${member.session.accessToken}`;
      await testUtils.setFeatureOverride(member.user.id, 'billing', true);
      await testUtils.joinFamily(member.user.id, userId);

      await createRepository(memberCookie).expect(201);
      await expect(getBilling(memberCookie)).resolves.toMatchObject({
        payer: { backupsAllowed: true },
        entitlement: { endsAt: null },
      });
    });

    it('keeps covering a member who left an entitled family until the end of the day', async () => {
      await entitle({ userId });
      const member = await testUtils.createUser('Member', 'member@example.com', 'member');
      const memberCookie = `yucca-access-token=${member.session.accessToken}`;
      await testUtils.setFeatureOverride(member.user.id, 'billing', true);
      await testUtils.createFamilyStay(member.user.id, userId, longAgo, new Date());

      await createRepository(memberCookie).expect(201);
      await expect(getBilling(memberCookie)).resolves.toMatchObject({
        coveredUntil: startOfUtcDay(addUtcDays(today, 1)).toISOString(),
      });

      await db
        .updateTable('billingAccountMemberHistory')
        .set({ leftAt: at(yesterday, 12) })
        .where('userId', '=', member.user.id)
        .execute();

      await createRepository(memberCookie).expect(403);
    });

    it('allows backups for a user who signed up on a domain after its rule was created', async () => {
      await grant('/api/billing/entitlements/domains', { domain: 'example.org', endsAt: null, reason: 'Partner' });
      const { user, session } = await testUtils.createUser('New', 'New@Example.org', 'new');
      await testUtils.setFeatureOverride(user.id, 'billing', true);

      await createRepository(`yucca-access-token=${session.accessToken}`).expect(201);
    });

    it('refuses backups for a user on another domain', async () => {
      await grant('/api/billing/entitlements/domains', { domain: 'example.org', endsAt: null, reason: 'Partner' });

      await createRepository().expect(403);
    });
  });

  describe('grant emails', () => {
    const fields = { endsAt: null, reason: 'Private staff rationale' };

    it('sends a generic confirmation only to the recipient without the staff reason', async () => {
      const created = await grant(grantPath(), { ...fields, freeGigabytes: 250, emailTemplate: 'generic' });

      expect(created.emailStatus).toBe('queued');
      expect(email.send).toHaveBeenCalledTimes(1);
      const [message, options] = email.send.mock.calls[0];
      expect(options).toMatchObject({ idempotencyKey: `storage-grant/${created.id}`, signal: expect.any(AbortSignal) });
      expect(message).toMatchObject({
        to: 'owner@example.com',
        tag: 'billing-storage-granted',
        subject: 'Your FUTO Backups storage allowance',
      });
      expect(message.htmlBody).toContain('250 GB of free storage');
      expect(message.textBody.replaceAll(/\s+/g, ' ')).toContain('without a subscription or payment card');
      expect(message.htmlBody).toContain('This allowance does not expire.');
      expect(message.htmlBody).toContain('backups and restores stop');
      expect(message.htmlBody).toContain('everyone shares your allowance');
      expect(message.htmlBody).toContain('/dashboard/billing');
      for (const body of [message.htmlBody, message.textBody]) {
        expect(body).not.toContain(fields.reason);
        expect(body).not.toContain('Thank you');
      }
    });

    it('thanks a subscriber and describes the waiver and UTC expiry', async () => {
      const endsAt = future();
      await grant(grantPath(), {
        ...fields,
        freeGigabytes: 100,
        requiresSubscription: true,
        endsAt: endsAt.toISOString(),
        emailTemplate: 'thank_you',
      });
      const [message] = email.send.mock.calls[0];
      expect(message.subject).toBe('Thank you for supporting FUTO Backups');
      expect(message.textBody.replaceAll(/\s+/g, ' ')).toContain('Thank you for helping make FUTO Backups better.');
      expect(message.htmlBody).toContain('in effect for the entire billing period');
      expect(message.htmlBody).toContain('Earlier charges still apply.');
      expect(message.htmlBody).toContain('usual charges apply');
      expect(message.htmlBody).toContain(endsAt.toISOString().slice(11, 16) + ' UTC');
      expect(message.htmlBody).not.toContain(fields.reason);
    });

    it('explains extra storage and the base price to a family member', async () => {
      const member = await testUtils.createUser('Member', 'member@example.com', 'member');
      await testUtils.joinFamily(member.user.id, userId);
      await grant(`/api/user/${member.user.id}/billing/entitlements`, {
        ...fields,
        freeGigabytes: 200,
        requiresSubscription: true,
        keepMinimum: true,
        emailTemplate: 'generic',
      });
      const [message] = email.send.mock.calls[0];
      expect(message.to).toBe('member@example.com');
      expect(message.htmlBody).toContain('200 GB of extra storage');
      expect(message.htmlBody).toContain('still pay the base price');
      expect(message.htmlBody).toContain('only when you manage your own billing');
      expect(message.htmlBody.indexOf('only when you manage your own billing')).toBeLessThan(
        message.htmlBody.indexOf('still pay the base price'),
      );
    });

    it('links to the dashboard when the billing page is unavailable', async () => {
      await testUtils.setFeatureOverride(userId, 'billing', false);
      await grant(grantPath(), { ...fields, emailTemplate: 'generic' });
      const [message] = email.send.mock.calls[0];
      expect(message.htmlBody).toContain('View dashboard');
      expect(message.htmlBody).not.toContain('/dashboard/billing');
      expect(message.htmlBody).not.toContain('exceed this allowance');
    });

    it('keeps existing clients and domain grants silent', async () => {
      expect(await grant(grantPath(), fields)).not.toHaveProperty('emailStatus');
      await grant('/api/billing/entitlements/domains', { ...fields, domain: 'example.com' });
      expect(email.send).not.toHaveBeenCalled();
    });

    it('rejects unknown templates, recipient overrides and domain emails', async () => {
      for (const body of [{ emailTemplate: 'unknown' }, { emailTemplate: 'generic', to: 'other@example.com' }]) {
        await admin()
          .post(grantPath())
          .set('Cookie', adminCookie)
          .send({ ...fields, ...body })
          .expect(400);
      }
      await admin()
        .post('/api/billing/entitlements/domains')
        .set('Cookie', adminCookie)
        .send({ ...fields, domain: 'example.com', emailTemplate: 'generic' })
        .expect(400);
      expect(email.send).not.toHaveBeenCalled();
      expect(await db.selectFrom('billingEntitlements').select('id').execute()).toHaveLength(0);
    });

    it.each(['disabled', 'unconfigured', 'bounced', 'complained'] as const)('skips email when %s', async (reason) => {
      if (reason === 'disabled') {
        await db.updateTable('users').set({ disabled: true }).where('id', '=', userId).execute();
      } else if (reason === 'unconfigured') {
        email.isEnabled.mockReturnValue(false);
      } else {
        await adminApp.get(EmailSuppressionRepository).add('owner@example.com', reason, 'test');
      }

      const { emailStatus } = await grant(grantPath(), { ...fields, emailTemplate: 'generic' });
      expect(emailStatus).toBe('skipped');
      expect(email.send).not.toHaveBeenCalled();
    });

    it('returns the saved grant when notification processing stalls', async () => {
      const controller = new AbortController();
      const timeout = jest.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal);
      email.send.mockImplementationOnce(() => {
        controller.abort();
        return new Promise(() => {});
      });

      try {
        const { id, emailStatus } = await grant(grantPath(), { ...fields, emailTemplate: 'generic' });
        expect(emailStatus).toBe('failed');
        expect(email.send).toHaveBeenCalledTimes(1);
        expect(await db.selectFrom('billingEntitlements').select('id').execute()).toEqual([{ id }]);
      } finally {
        timeout.mockRestore();
      }
    });

    it('keeps the grant if delivery fails and reports that separately', async () => {
      email.send.mockRejectedValueOnce(new Error('unavailable'));
      const { id, emailStatus } = await grant(grantPath(), { ...fields, emailTemplate: 'thank_you' });
      expect(emailStatus).toBe('failed');
      expect(email.send).toHaveBeenCalledTimes(1);
      expect(email.send.mock.calls[0][0].htmlBody).toContain('Unlimited free storage');
      expect(await db.selectFrom('billingEntitlements').select('id').execute()).toEqual([{ id }]);
    });
  });

  describe('admin', () => {
    it.each([0, -1, 1.5, 9_007_200, null, '100'])('rejects an invalid quota of %p', async (freeGigabytes) => {
      await admin()
        .post(`/api/user/${userId}/billing/entitlements`)
        .set('Cookie', adminCookie)
        .send({ freeGigabytes, endsAt: null, reason: 'Contributor' })
        .expect(400);
    });

    it('rejects keeping a base price without a subscription', async () => {
      const grant = { keepMinimum: true, endsAt: null, reason: 'Test' };
      await admin().post(`/api/user/${userId}/billing/entitlements`).set('Cookie', adminCookie).send(grant).expect(400);
      await admin()
        .post('/api/billing/entitlements/domains')
        .set('Cookie', adminCookie)
        .send({ ...grant, domain: 'example.com', requiresSubscription: false })
        .expect(400);
    });

    it('rejects a domain quota instead of silently granting unlimited storage', async () => {
      await admin()
        .post('/api/billing/entitlements/domains')
        .set('Cookie', adminCookie)
        .send({ domain: 'example.com', freeGigabytes: 100, endsAt: null, reason: 'Test' })
        .expect(400);
    });

    it('grants an entitlement to a user', async () => {
      const endsAt = future();

      const { body } = await admin()
        .post(`/api/user/${userId}/billing/entitlements`)
        .set('Cookie', adminCookie)
        .send({ endsAt: endsAt.toISOString(), reason: 'Trial' })
        .expect(201);

      expect(body).toMatchObject({
        userId,
        email: 'owner@example.com',
        domain: null,
        endsAt: endsAt.toISOString(),
        revokedAt: null,
        revokedBy: null,
        reason: 'Trial',
        createdBy: 'admin',
      });
      await expect(getBilling()).resolves.toMatchObject({ entitlement: { endsAt: endsAt.toISOString() } });
    });

    it('refuses an end date in the past', async () => {
      await admin()
        .post(`/api/user/${userId}/billing/entitlements`)
        .set('Cookie', adminCookie)
        .send({ endsAt: new Date(Date.now() - 1000).toISOString(), reason: 'Trial' })
        .expect(400);
      await admin()
        .post('/api/billing/entitlements/domains')
        .set('Cookie', adminCookie)
        .send({ domain: 'example.org', endsAt: new Date(Date.now() - 1000).toISOString(), reason: 'Partner' })
        .expect(400);
    });

    it('refuses an entitlement for an unknown user', async () => {
      await admin()
        .post('/api/user/00000000-0000-4000-8000-000000000000/billing/entitlements')
        .set('Cookie', adminCookie)
        .send({ endsAt: null, reason: 'Trial' })
        .expect(404);
    });

    it('requires an admin', async () => {
      await admin().get('/api/billing/entitlements').expect(401);
    });

    it('grants a domain entitlement and normalises the domain', async () => {
      const { body } = await admin()
        .post('/api/billing/entitlements/domains')
        .set('Cookie', adminCookie)
        .send({ domain: ' @Example.ORG ', endsAt: null, reason: 'Partner org' })
        .expect(201);

      expect(body).toMatchObject({
        domain: 'example.org',
        userId: null,
        email: null,
        endsAt: null,
        revokedAt: null,
        createdBy: 'admin',
      });
    });

    it('refuses something that is not a domain', async () => {
      for (const domain of ['not a domain', 'user@example.org', 'localhost']) {
        await admin()
          .post('/api/billing/entitlements/domains')
          .set('Cookie', adminCookie)
          .send({ domain, endsAt: null, reason: 'Partner org' })
          .expect(400);
      }
    });

    it('revokes an entitlement once', async () => {
      const { body: created } = await admin()
        .post(`/api/user/${userId}/billing/entitlements`)
        .set('Cookie', adminCookie)
        .send({ endsAt: null, reason: 'Trial' })
        .expect(201);

      const { body: revoked } = await admin()
        .post(`/api/billing/entitlements/${created.id}/revoke`)
        .set('Cookie', adminCookie)
        .expect(200);

      expect(revoked).toMatchObject({
        id: created.id,
        email: 'owner@example.com',
        revokedAt: expect.any(String),
        revokedBy: 'admin',
      });

      await admin().post(`/api/billing/entitlements/${created.id}/revoke`).set('Cookie', adminCookie).expect(409);
      await admin()
        .post('/api/billing/entitlements/00000000-0000-4000-8000-000000000000/revoke')
        .set('Cookie', adminCookie)
        .expect(404);
      await expect(getBilling()).resolves.toMatchObject({ entitlement: null });
    });

    it("lists a user's own and domain entitlements and the one in force", async () => {
      const endsAt = future();
      await admin()
        .post(`/api/user/${userId}/billing/entitlements`)
        .set('Cookie', adminCookie)
        .send({ endsAt: endsAt.toISOString(), reason: 'Trial' })
        .expect(201);
      await admin()
        .post('/api/billing/entitlements/domains')
        .set('Cookie', adminCookie)
        .send({ domain: 'example.com', endsAt: null, reason: 'Partner org' })
        .expect(201);
      await entitle({ domain: 'elsewhere.org' });

      const { body } = await admin()
        .get(`/api/user/${userId}/billing/entitlements`)
        .set('Cookie', adminCookie)
        .expect(200);

      expect(body.current).toEqual({ endsAt: null });
      expect(body.entitlements).toHaveLength(2);
      expect(body.entitlements).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            userId,
            email: 'owner@example.com',
            domain: null,
            endsAt: endsAt.toISOString(),
          }),
          expect.objectContaining({ userId: null, email: null, domain: 'example.com', endsAt: null }),
        ]),
      );

      const { body: all } = await admin().get('/api/billing/entitlements').set('Cookie', adminCookie).expect(200);
      expect(all.entitlements).toHaveLength(3);
      expect(all.entitlements).toContainEqual(expect.objectContaining({ domain: 'example.com', email: null }));

      await expect(getBilling()).resolves.toMatchObject({ entitlement: { endsAt: null } });
    });

    it('shows no entitlement in force when the only one was revoked', async () => {
      await entitle({ domain: 'example.com', revokedAt: longAgo, revokedBy: 'admin' });

      const { body } = await admin()
        .get(`/api/user/${userId}/billing/entitlements`)
        .set('Cookie', adminCookie)
        .expect(200);

      expect(body.current).toBeNull();
      expect(body.entitlements).toEqual([expect.objectContaining({ domain: 'example.com', revokedBy: 'admin' })]);
      await expect(getBilling()).resolves.toMatchObject({ entitlement: null });
    });
  });
});
