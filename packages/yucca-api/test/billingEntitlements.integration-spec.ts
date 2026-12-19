import { EmailRepository } from '@common/server/email';
import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Insertable, Kysely } from 'kysely';
import { MB } from 'src/constants.js';
import { env } from 'src/env.js';
import { AdminOidcRepository } from 'src/repositories/adminOidc.repository.js';
import { BillingProviderRepository } from 'src/repositories/billingProvider.repository.js';
import { BillingProviderName, BillingRoute, BillingStatus } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { BillingEntitlementTable } from 'src/schema/tables/billingEntitlement.table.js';
import { BillingUsageService } from 'src/services/billingUsage.service.js';
import { getKyselyConfig } from 'src/utils/database.js';
import { addUtcDays, billingMonthDaysOn, dayMegabyteMonths, startOfUtcDay, toUtcDay } from 'src/utils/usageMath.js';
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

  const admin = () => request(adminApp.getHttpServer());

  const grant = async (path: string, body: object) => {
    const { body: entitlement } = await admin().post(path).set('Cookie', adminCookie).send(body).expect(201);

    return entitlement as { id: string };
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

  const billedOn = (day: string, startedAt: Date) => dayMegabyteMonths(1000 * MB, billingMonthDaysOn(startedAt, day));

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
        billingCycleAnchor: startedAt,
        syncedAt: new Date(),
      })
      .execute();
  };

  const store = async (id: string, readings: [Date, number][]) => {
    const repository = await testUtils.createRepository(id);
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
      .useValue({ isEnabled: jest.fn(() => false), send: jest.fn(), sendBatch: jest.fn() })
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

    it('records entitled days as free', async () => {
      await entitle({ userId });
      await store(userId, [
        [at(yesterday, 12), 1000],
        [at(today, 0), 1000],
      ]);

      await usage.runJobs(new Date());

      expect(await usageRecord(userId)).toEqual({ billableBytes: 1000 * MB, entitled: true, megabyteMonths: 0 });
    });

    it('records days as before without an entitlement', async () => {
      await store(userId, [
        [at(yesterday, 12), 1000],
        [at(today, 0), 1000],
      ]);

      await usage.runJobs(new Date());

      expect(await usageRecord(userId)).toEqual({
        billableBytes: 1000 * MB,
        entitled: false,
        megabyteMonths: billedOn(yesterday, at(yesterday, 0)),
      });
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
        megabyteMonths: billedOn(yesterday, at(dayBefore, 0)),
      });
    });

    describe('for a family', () => {
      let memberId: string;

      beforeEach(async () => {
        const member = await testUtils.createUser('Member', 'member@example.com', 'member');
        memberId = member.user.id;
        await testUtils.createFamilyStay(memberId, userId, longAgo);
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

      it("bills a member's own subscription when the owner is neither paying nor entitled", async () => {
        await db.deleteFrom('billingSubscriptions').execute();
        await db.deleteFrom('billingCustomers').execute();
        await subscribeDirectly(memberId, at(yesterday, 0));
        await store(memberId, [
          [at(yesterday, 12), 1000],
          [at(today, 0), 1000],
        ]);

        await usage.runJobs(new Date());

        expect(await usageRecord(memberId)).toMatchObject({
          billableBytes: 1000 * MB,
          megabyteMonths: billedOn(yesterday, at(yesterday, 0)),
        });
      });
    });
  });

  describe('backups', () => {
    beforeEach(() => {
      env.BILLING_STARTS_AT = longAgo;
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

  describe('admin', () => {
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
