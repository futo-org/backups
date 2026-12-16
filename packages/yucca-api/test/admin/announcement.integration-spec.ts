import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { AdminOidcRepository } from 'src/repositories/adminOidc.repository.js';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../../src/modules/admin.module.js';
import { newMetricServiceMock } from '../mocks.js';
import { testUtils } from './testUtils.js';

const authCookie = ['yucca-admin-sub=admin', 'yucca-admin-access-token=token'];

const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

describe('AnnouncementController (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      controllers,
      providers: [MetricService, ...providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .overrideProvider(AdminOidcRepository)
      .useValue({ onModuleInit: jest.fn(), fetchUserInfo: jest.fn().mockResolvedValue({ sub: 'admin' }) })
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('/api');
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await testUtils.resetDatabase();
  });

  const api = () => request(app.getHttpServer());

  const create = (body: object) =>
    api()
      .post('/api/announcements')
      .set('Cookie', authCookie)
      .send({
        title: 'Scheduled maintenance',
        body: 'Backups pause for an hour.',
        severity: 'warning',
        dismissable: false,
        expiresAt: inAnHour(),
        ...body,
      });

  const update = (id: string, body: object) =>
    api().patch(`/api/announcements/${id}`).set('Cookie', authCookie).send(body);

  it('requires authentication', async () => {
    await api().get('/api/announcements').expect(401);
    await api().post('/api/announcements').send({}).expect(401);
  });

  describe('POST /announcements', () => {
    it('creates an announcement that targets everyone by default', async () => {
      const { body } = await create({}).expect(201);

      expect(body.announcement).toMatchObject({
        title: 'Scheduled maintenance',
        severity: 'warning',
        dismissable: false,
        showSignedOut: false,
        linkLabel: null,
        linkUrl: null,
        apps: [],
        connectionTypes: [],
        featureFlags: [],
        testingGroupIds: [],
        createdBy: 'admin',
      });
    });

    it('stores targeting', async () => {
      const group = await testUtils.createTestingGroup('Beta', { stage: 'beta' });

      const { body } = await create({
        apps: ['macos', 'macos', 'windows'],
        connectionTypes: ['restic'],
        featureFlags: ['billing'],
        testingGroupIds: [group.id],
      }).expect(201);

      expect(body.announcement).toMatchObject({
        apps: ['macos', 'windows'],
        connectionTypes: ['restic'],
        featureFlags: ['billing'],
        testingGroupIds: [group.id],
      });
    });

    it.each([
      ['an expiry in the past', { expiresAt: new Date(Date.now() - 1000).toISOString() }],
      ['a link label without a URL', { linkLabel: 'Read more' }],
      ['a non-http link', { linkLabel: 'Read more', linkUrl: 'javascript:alert(1)' }],
      ['an unknown feature flag', { featureFlags: ['nope'] }],
      ['an unknown testing group', { testingGroupIds: ['00000000-0000-4000-8000-000000000000'] }],
      ['an unknown app', { apps: ['fridge'] }],
      [
        'showing a user-targeted announcement to signed-out visitors',
        { showSignedOut: true, featureFlags: ['billing'] },
      ],
      ['an unknown severity', { severity: 'meh' }],
    ])('rejects %s', async (_, body) => {
      await create(body).expect(400);
    });
  });

  it('stores whether signed-out visitors see it', async () => {
    const { body } = await create({ showSignedOut: true, apps: ['web'] }).expect(201);

    expect(body.announcement.showSignedOut).toBe(true);
  });

  describe('GET /announcements', () => {
    it('lists every announcement, expired ones included, newest first', async () => {
      await create({ title: 'First' }).expect(201);
      const { body: second } = await create({ title: 'Second' }).expect(201);
      await update(second.announcement.id, { expiresAt: new Date(Date.now() + 1000).toISOString() }).expect(200);

      const { body } = await api().get('/api/announcements').set('Cookie', authCookie).expect(200);

      expect(body.items.map((item: { title: string }) => item.title)).toEqual(['Second', 'First']);
    });
  });

  describe('GET /announcements/:id', () => {
    it('returns one announcement', async () => {
      const { body: created } = await create({ title: 'Read me' }).expect(201);

      const { body } = await api()
        .get(`/api/announcements/${created.announcement.id}`)
        .set('Cookie', authCookie)
        .expect(200);

      expect(body.announcement).toMatchObject({ id: created.announcement.id, title: 'Read me' });
    });

    it('returns 404 for an unknown announcement', async () => {
      await api().get('/api/announcements/00000000-0000-4000-8000-000000000000').set('Cookie', authCookie).expect(404);
    });
  });

  describe('PATCH /announcements/:id', () => {
    it('changes only the given fields', async () => {
      const { body: created } = await create({ linkLabel: 'Status', linkUrl: 'https://status.example.com' }).expect(
        201,
      );

      const { body } = await update(created.announcement.id, { title: 'Maintenance done', apps: ['web'] }).expect(200);

      expect(body.announcement).toMatchObject({
        title: 'Maintenance done',
        body: 'Backups pause for an hour.',
        linkLabel: 'Status',
        linkUrl: 'https://status.example.com',
        apps: ['web'],
      });
    });

    it('clears the link when both fields are nulled', async () => {
      const { body: created } = await create({ linkLabel: 'Status', linkUrl: 'https://status.example.com' }).expect(
        201,
      );

      const { body } = await update(created.announcement.id, { linkLabel: null, linkUrl: null }).expect(200);

      expect(body.announcement).toMatchObject({ linkLabel: null, linkUrl: null });
    });

    it('rejects removing only half of the link', async () => {
      const { body: created } = await create({ linkLabel: 'Status', linkUrl: 'https://status.example.com' }).expect(
        201,
      );

      await update(created.announcement.id, { linkUrl: null }).expect(400);
    });

    it('accepts an expiry in the past to end an announcement early', async () => {
      const { body: created } = await create({}).expect(201);
      const now = new Date().toISOString();

      const { body } = await update(created.announcement.id, { expiresAt: now }).expect(200);

      expect(body.announcement.expiresAt).toBe(now);
    });

    it('returns 404 for an unknown announcement', async () => {
      await update('00000000-0000-4000-8000-000000000000', { title: 'x' }).expect(404);
    });
  });

  describe('DELETE /announcements/:id', () => {
    it('deletes the announcement', async () => {
      const { body: created } = await create({}).expect(201);

      await api().delete(`/api/announcements/${created.announcement.id}`).set('Cookie', authCookie).expect(204);
      await api().delete(`/api/announcements/${created.announcement.id}`).set('Cookie', authCookie).expect(404);
    });
  });
});
