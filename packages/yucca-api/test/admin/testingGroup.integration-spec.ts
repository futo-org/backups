import { EmailRepository } from '@common/server/email';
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

describe('TestingGroupController (e2e)', () => {
  let app: INestApplication<App>;
  const email = {
    isEnabled: jest.fn(() => true),
    send: jest.fn(),
    sendBatch: jest.fn(async (messages: { to: string }[]) =>
      messages.map(({ to }) => ({ to, errorCode: 0, message: 'sent' })),
    ),
  };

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
      .overrideProvider(EmailRepository)
      .useValue(email)
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('/api');
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    await testUtils.resetDatabase();
  });

  const api = () => request(app.getHttpServer());

  const create = (body: object) => api().post('/api/testing-groups').set('Cookie', authCookie).send(body);

  const createGroup = async (body: object = { name: 'Early adopters', stage: 'experimental' }) => {
    const { body: response } = await create(body).expect(201);
    return response.group;
  };

  const userFeatures = async (userId: string) => {
    const { body } = await api().get(`/api/user/${userId}/features`).set('Cookie', authCookie).expect(200);
    return body;
  };

  it('requires authentication', async () => {
    await api().get('/api/testing-groups').expect(401);
    await api().post('/api/testing-groups').send({ name: 'Testers', stage: 'beta' }).expect(401);
  });

  describe('POST /testing-groups', () => {
    it('resolves the flags a stage grants', async () => {
      const group = await createGroup({ name: 'Beta testers', stage: 'beta' });

      expect(group).toEqual(
        expect.objectContaining({
          name: 'Beta testers',
          stage: 'beta',
          flags: [],
          grantedFlags: ['families', 'billing'],
          memberCount: 0,
        }),
      );
    });

    it('accepts specific flags instead of a stage', async () => {
      const group = await createGroup({ name: 'Billing pilots', flags: ['billing', 'billing'] });

      expect(group).toEqual(expect.objectContaining({ stage: null, flags: ['billing'], grantedFlags: ['billing'] }));
    });

    it('rejects a group without a scope or with an unknown flag', async () => {
      await create({ name: 'Empty' }).expect(400);
      await create({ name: 'Typo', flags: ['bilin'] }).expect(400);
      await create({ name: 'Retired', stage: 'retired' }).expect(400);
    });

    it('rejects a duplicate name regardless of case', async () => {
      await createGroup({ name: 'Early adopters', stage: 'beta' });

      await create({ name: 'early ADOPTERS', stage: 'beta' }).expect(409);
    });
  });

  it('lets only one of two concurrent case-variant names through', async () => {
    const statuses = await Promise.all([
      create({ name: 'Early adopters', stage: 'beta' }),
      create({ name: 'EARLY ADOPTERS', stage: 'beta' }),
    ]).then((responses) => responses.map((response) => response.status).sort());

    expect(statuses).toEqual([201, 409]);
  });

  it('refuses to rename a group onto another one', async () => {
    await createGroup({ name: 'Early adopters', stage: 'beta' });
    const other = await createGroup({ name: 'Other', stage: 'beta' });

    await api()
      .patch(`/api/testing-groups/${other.id}`)
      .set('Cookie', authCookie)
      .send({ name: 'early adopters' })
      .expect(409);
  });

  describe('PATCH /testing-groups/:id', () => {
    it('changes the scope', async () => {
      const group = await createGroup();

      const { body } = await api()
        .patch(`/api/testing-groups/${group.id}`)
        .set('Cookie', authCookie)
        .send({ stage: null, flags: ['families'] })
        .expect(200);

      expect(body.group).toEqual(
        expect.objectContaining({ stage: null, flags: ['families'], grantedFlags: ['families'] }),
      );
    });

    it('toggles the Discord tester role and keeps it when other fields change', async () => {
      const group = await createGroup();
      expect(group.discordTesterRole).toBe(false);

      await api()
        .patch(`/api/testing-groups/${group.id}`)
        .set('Cookie', authCookie)
        .send({ discordTesterRole: true })
        .expect(200);
      const { body } = await api()
        .patch(`/api/testing-groups/${group.id}`)
        .set('Cookie', authCookie)
        .send({ name: 'Renamed' })
        .expect(200);

      expect(body.group).toEqual(expect.objectContaining({ name: 'Renamed', discordTesterRole: true }));
    });
  });

  describe('members', () => {
    it('adds users, emails the new ones and reflects the grant on their flags', async () => {
      const group = await createGroup({ name: 'Bit-units pilots', flags: ['bit-units'] });
      const alice = await testUtils.createUser({ email: 'alice@example.com' });
      const bob = await testUtils.createUser({ email: 'bob@example.com' });

      const { body } = await api()
        .post(`/api/testing-groups/${group.id}/members`)
        .set('Cookie', authCookie)
        .send({ userIds: [alice.id, bob.id], notify: true })
        .expect(201);

      expect(body.added.sort()).toEqual([alice.id, bob.id].sort());
      expect(body.notified).toBe(2);
      expect(email.sendBatch).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            to: 'alice@example.com',
            tag: 'testing-group-added',
            subject: expect.stringContaining('Bit-units pilots'),
          }),
        ]),
      );
      await expect(userFeatures(alice.id)).resolves.toEqual(
        expect.objectContaining({
          features: expect.objectContaining({ 'bit-units': true }),
          testingGroups: [{ id: group.id, name: 'Bit-units pilots', grantedFlags: ['bit-units'] }],
        }),
      );
    });

    it('skips existing members, disabled accounts and suppressed addresses when emailing', async () => {
      const group = await createGroup();
      const member = await testUtils.createUser({ email: 'member@example.com' });
      const disabled = await testUtils.createUser({ email: 'disabled@example.com', disabled: true });
      const bounced = await testUtils.createUser({ email: 'bounced@example.com' });
      await testUtils.addEmailSuppression('bounced@example.com', 'bounced');
      await api()
        .post(`/api/testing-groups/${group.id}/members`)
        .set('Cookie', authCookie)
        .send({ userIds: [member.id], notify: false })
        .expect(201);

      const { body } = await api()
        .post(`/api/testing-groups/${group.id}/members`)
        .set('Cookie', authCookie)
        .send({ userIds: [member.id, disabled.id, bounced.id], notify: true })
        .expect(201);

      expect(body.added.sort()).toEqual([disabled.id, bounced.id].sort());
      expect(body.notified).toBe(0);
      expect(email.sendBatch).not.toHaveBeenCalled();
    });

    it('does not email when asked not to', async () => {
      const group = await createGroup();
      const user = await testUtils.createUser();

      const { body } = await api()
        .post(`/api/testing-groups/${group.id}/members`)
        .set('Cookie', authCookie)
        .send({ userIds: [user.id], notify: false })
        .expect(201);

      expect(body).toEqual({ added: [user.id], notified: 0 });
      expect(email.sendBatch).not.toHaveBeenCalled();
    });

    it('rejects unknown users', async () => {
      const group = await createGroup();

      await api()
        .post(`/api/testing-groups/${group.id}/members`)
        .set('Cookie', authCookie)
        .send({ userIds: ['00000000-0000-4000-8000-000000000000'], notify: false })
        .expect(400);
    });

    it('removes a member', async () => {
      const group = await createGroup({ name: 'Bit-units pilots', flags: ['bit-units'] });
      const user = await testUtils.createUser();
      await api()
        .post(`/api/testing-groups/${group.id}/members`)
        .set('Cookie', authCookie)
        .send({ userIds: [user.id], notify: false })
        .expect(201);

      await api().delete(`/api/testing-groups/${group.id}/members/${user.id}`).set('Cookie', authCookie).expect(204);

      await expect(userFeatures(user.id)).resolves.toEqual(
        expect.objectContaining({ features: expect.objectContaining({ 'bit-units': false }), testingGroups: [] }),
      );
      await api().delete(`/api/testing-groups/${group.id}/members/${user.id}`).set('Cookie', authCookie).expect(404);
    });
  });

  describe('invite links', () => {
    it('creates several links per group and revokes one', async () => {
      const group = await createGroup();
      const link = (body: object) =>
        api().post(`/api/testing-groups/${group.id}/invite-links`).set('Cookie', authCookie).send(body).expect(201);

      const { body: first } = await link({ label: 'Discord', maxUses: 10 });
      const { body: second } = await link({});

      expect(first.inviteLink).toEqual(
        expect.objectContaining({ label: 'Discord', maxUses: 10, uses: 0, revokedAt: null }),
      );
      expect(first.inviteLink.inviteUrl).toMatch(/^http:\/\/localhost:5173\/testing-groups\/join\?token=[\w-]{24}$/);
      expect(second.inviteLink.inviteUrl).not.toBe(first.inviteLink.inviteUrl);

      const { body: revoked } = await api()
        .delete(`/api/testing-groups/${group.id}/invite-links/${first.inviteLink.id}`)
        .set('Cookie', authCookie)
        .expect(200);
      expect(revoked.inviteLink.revokedAt).not.toBeNull();

      const { body } = await api().get(`/api/testing-groups/${group.id}`).set('Cookie', authCookie).expect(200);
      expect(body.inviteLinks).toHaveLength(2);
    });

    it('rejects a link from another group', async () => {
      const group = await createGroup();
      const other = await createGroup({ name: 'Other', stage: 'beta' });
      const { body } = await api()
        .post(`/api/testing-groups/${other.id}/invite-links`)
        .set('Cookie', authCookie)
        .send({})
        .expect(201);

      await api()
        .delete(`/api/testing-groups/${group.id}/invite-links/${body.inviteLink.id}`)
        .set('Cookie', authCookie)
        .expect(404);
    });
  });

  describe('DELETE /testing-groups/:id', () => {
    it('removes the group and its grants', async () => {
      const group = await createGroup({ name: 'Bit-units pilots', flags: ['bit-units'] });
      const user = await testUtils.createUser();
      await api()
        .post(`/api/testing-groups/${group.id}/members`)
        .set('Cookie', authCookie)
        .send({ userIds: [user.id], notify: false })
        .expect(201);

      await api().delete(`/api/testing-groups/${group.id}`).set('Cookie', authCookie).expect(204);

      await api().get(`/api/testing-groups/${group.id}`).set('Cookie', authCookie).expect(404);
      await expect(userFeatures(user.id)).resolves.toEqual(
        expect.objectContaining({ features: expect.objectContaining({ 'bit-units': false }) }),
      );
    });
  });
});
