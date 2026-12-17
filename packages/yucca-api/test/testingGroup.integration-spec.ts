import { EmailRepository } from '@common/server/email';
import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../src/modules/api.module.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

type TestUser = Awaited<ReturnType<typeof testUtils.createUser>>;

describe('TestingGroupController (e2e)', () => {
  let app: INestApplication<App>;
  let alice: TestUser;
  let bob: TestUser;

  const as = ({ session }: TestUser) => `yucca-access-token=${session.accessToken}`;

  const preview = (token: string) => request(app.getHttpServer()).get('/api/testing-groups/join').query({ token });

  const join = (user: TestUser, token: string) =>
    request(app.getHttpServer()).post('/api/testing-groups/join').set('Cookie', as(user)).send({ token });

  const features = async (user: TestUser) => {
    const { body } = await request(app.getHttpServer()).get('/api/auth').set('Cookie', as(user)).expect(200);
    return body.features;
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      controllers,
      providers: [MetricService, ...providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .overrideProvider(EmailRepository)
      .useValue({ isEnabled: jest.fn(() => false), send: jest.fn(), sendBatch: jest.fn() })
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
    bob = await testUtils.createUser('Bob', 'bob@example.com', 'bob');
  });

  describe('GET /testing-groups/join', () => {
    it('describes the group behind a usable link without authentication', async () => {
      const group = await testUtils.createTestingGroup({ name: 'Early adopters', stage: 'experimental' });
      const link = await testUtils.createTestingGroupInviteLink(group.id);

      const { body } = await preview(link.token).expect(200);

      expect(body).toEqual({ name: 'Early adopters', description: null });
    });

    it.each([
      ['revoked', { revokedAt: new Date() }],
      ['expired', { expiresAt: new Date(Date.now() - 1000) }],
      ['used up', { maxUses: 0 }],
    ])('hides a %s link', async (_, options) => {
      const group = await testUtils.createTestingGroup({ stage: 'beta' });
      const link = await testUtils.createTestingGroupInviteLink(group.id, options);

      await preview(link.token).expect(404);
    });

    it('rejects an unknown token', async () => {
      await preview('nope').expect(404);
    });
  });

  describe('POST /testing-groups/join', () => {
    it('requires authentication', async () => {
      await request(app.getHttpServer()).post('/api/testing-groups/join').send({ token: 'x' }).expect(401);
    });

    it('adds the user and turns on the flags the group grants', async () => {
      const group = await testUtils.createTestingGroup({ flags: ['bit-units'] });
      const link = await testUtils.createTestingGroupInviteLink(group.id);
      await expect(features(alice)).resolves.toMatchObject({ 'bit-units': false });

      const { body } = await join(alice, link.token).expect(201);

      expect(body).toEqual({ alreadyMember: false });
      await expect(features(alice)).resolves.toMatchObject({ 'bit-units': true, 'support-log-streaming': false });
      await expect(features(bob)).resolves.toMatchObject({ 'bit-units': false });
      await expect(testUtils.getTestingGroupInviteLink(link.id)).resolves.toMatchObject({ uses: 1 });
    });

    it('grants every flag at the group stage and riper ones', async () => {
      const group = await testUtils.createTestingGroup({ stage: 'experimental' });
      const link = await testUtils.createTestingGroupInviteLink(group.id);

      await join(alice, link.token).expect(201);

      await expect(features(alice)).resolves.toMatchObject({ 'bit-units': true, 'support-log-streaming': true });
    });

    it('lets a per-user override switch a granted flag off', async () => {
      const group = await testUtils.createTestingGroup({ stage: 'experimental' });
      const link = await testUtils.createTestingGroupInviteLink(group.id);
      await testUtils.setFeatureOverride(alice.user.id, 'bit-units', false);

      await join(alice, link.token).expect(201);

      await expect(features(alice)).resolves.toMatchObject({ 'bit-units': false, 'support-log-streaming': true });
    });

    it('stops accepting joins once the use limit is reached', async () => {
      const group = await testUtils.createTestingGroup({ stage: 'beta' });
      const link = await testUtils.createTestingGroupInviteLink(group.id, { maxUses: 1 });

      await join(alice, link.token).expect(201);
      await expect(testUtils.getTestingGroupInviteLink(link.id)).resolves.toMatchObject({ uses: 1 });

      await join(bob, link.token).expect(404);
      await expect(testUtils.getTestingGroupMembers(group.id)).resolves.toHaveLength(1);
    });

    it('reports an existing membership without counting a use', async () => {
      const group = await testUtils.createTestingGroup({ stage: 'beta' });
      const link = await testUtils.createTestingGroupInviteLink(group.id, { maxUses: 5 });
      await join(alice, link.token).expect(201);

      const { body } = await join(alice, link.token).expect(201);

      expect(body).toEqual({ alreadyMember: true });
      await expect(testUtils.getTestingGroupInviteLink(link.id)).resolves.toMatchObject({ uses: 1 });
    });

    it('never lets concurrent joins overshoot the use limit', async () => {
      const group = await testUtils.createTestingGroup({ stage: 'beta' });
      const link = await testUtils.createTestingGroupInviteLink(group.id, { maxUses: 1 });

      const statuses = await Promise.all([join(alice, link.token), join(bob, link.token)]).then((responses) =>
        responses.map((response) => response.status).sort(),
      );

      expect(statuses).toEqual([201, 404]);
      await expect(testUtils.getTestingGroupMembers(group.id)).resolves.toHaveLength(1);
    });
  });
});
