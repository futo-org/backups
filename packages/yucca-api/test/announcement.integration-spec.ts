import { MetricService } from '@common/server/otel';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../src/modules/api.module.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

type TestUser = Awaited<ReturnType<typeof testUtils.createUser>>;

describe('AnnouncementController (e2e)', () => {
  let app: INestApplication<App>;
  let alice: TestUser;

  const list = (app_: string, user?: TestUser) => {
    const call = request(app.getHttpServer()).get('/api/announcements').query({ app: app_ });
    return user ? call.set('Cookie', `yucca-access-token=${user.session.accessToken}`) : call;
  };

  const titles = async (app_: string, user?: TestUser) => {
    const { body } = await list(app_, user).expect(200);
    return body.items.map((item: { title: string }) => item.title);
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      controllers,
      providers: [MetricService, ...providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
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
    alice = await testUtils.createUser('Alice', 'alice@example.com', 'alice');
  });

  it('serves announcements meant for signed-out visitors without authentication', async () => {
    const announcement = await testUtils.createAnnouncement({
      showSignedOut: true,
      severity: 'warning',
      linkLabel: 'Status page',
      linkUrl: 'https://status.example.com',
    });

    const { body } = await list('web').expect(200);

    expect(body.items).toEqual([
      {
        id: announcement.id,
        title: 'Scheduled maintenance',
        body: 'Backups pause for an hour.',
        severity: 'warning',
        dismissable: true,
        link: { label: 'Status page', url: 'https://status.example.com' },
        expiresAt: announcement.expiresAt.toISOString(),
      },
    ]);
  });

  it('hides announcements not meant for signed-out visitors from them', async () => {
    await testUtils.createAnnouncement({ title: 'Members only' });
    await testUtils.createAnnouncement({ title: 'Everyone', showSignedOut: true });

    expect(await titles('web')).toEqual(['Everyone']);
    expect(await titles('web', alice)).toEqual(['Everyone', 'Members only']);
  });

  it('treats an invalid session as signed out', async () => {
    await testUtils.createAnnouncement({ title: 'Members only' });
    await testUtils.createAnnouncement({ title: 'Everyone', showSignedOut: true });

    const { body } = await request(app.getHttpServer())
      .get('/api/announcements')
      .query({ app: 'web' })
      .set('Cookie', 'yucca-access-token=nope')
      .expect(200);

    expect(body.items.map((item: { title: string }) => item.title)).toEqual(['Everyone']);
  });

  it('rejects an unknown app', async () => {
    await list('fridge').expect(400);
  });

  it('hides expired announcements', async () => {
    await testUtils.createAnnouncement({ title: 'Over', expiresAt: new Date(Date.now() - 1000) });
    await testUtils.createAnnouncement({ title: 'Live' });

    expect(await titles('web', alice)).toEqual(['Live']);
  });

  it('filters by app', async () => {
    await testUtils.createAnnouncement({ title: 'Desktop', apps: ['macos', 'windows'] });
    await testUtils.createAnnouncement({ title: 'Everywhere' });

    expect(await titles('windows', alice)).toEqual(['Everywhere', 'Desktop']);
    expect(await titles('web', alice)).toEqual(['Everywhere']);
  });

  it('filters by connection type and hides user-targeted announcements from signed-out callers', async () => {
    await testUtils.createAnnouncement({ title: 'Mac users', connectionTypes: ['macos'] });
    await testUtils.createAnnouncement({ title: 'Restic users', connectionTypes: ['restic'] });
    await testUtils.createConnection(alice.user.id, 'macos', 'Laptop');

    expect(await titles('web', alice)).toEqual(['Mac users']);
    expect(await titles('web')).toEqual([]);
  });

  it('filters by resolved feature flag', async () => {
    await testUtils.createAnnouncement({ title: 'Bit units', featureFlags: ['bit-units'] });
    const bob = await testUtils.createUser('Bob', 'bob@example.com', 'bob');
    const group = await testUtils.createTestingGroup({ flags: ['bit-units'] });
    await testUtils.addTestingGroupMember(group.id, bob.user.id);

    expect(await titles('web', bob)).toEqual(['Bit units']);
    expect(await titles('web', alice)).toEqual([]);
  });

  it('filters by testing group membership', async () => {
    const group = await testUtils.createTestingGroup({ stage: 'beta' });
    await testUtils.createAnnouncement({ title: 'Beta testers', testingGroupIds: [group.id] });

    expect(await titles('web', alice)).toEqual([]);
    await testUtils.addTestingGroupMember(group.id, alice.user.id);
    expect(await titles('web', alice)).toEqual(['Beta testers']);
  });

  it('requires every targeting dimension to match', async () => {
    await testUtils.createAnnouncement({ title: 'Narrow', apps: ['macos'], connectionTypes: ['macos'] });
    await testUtils.createConnection(alice.user.id, 'macos', 'Laptop');

    expect(await titles('macos', alice)).toEqual(['Narrow']);
    expect(await titles('web', alice)).toEqual([]);
    expect(await titles('macos')).toEqual([]);
  });

  it('lists the most severe first, then the newest', async () => {
    await testUtils.createAnnouncement({ title: 'Old info', createdAt: new Date(Date.now() - 2000) });
    await testUtils.createAnnouncement({ title: 'Danger', severity: 'danger', createdAt: new Date(Date.now() - 3000) });
    await testUtils.createAnnouncement({ title: 'New info' });

    expect(await titles('web', alice)).toEqual(['Danger', 'New info', 'Old info']);
  });
});
