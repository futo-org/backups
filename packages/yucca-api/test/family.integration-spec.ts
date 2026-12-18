import { EmailRepository } from '@common/server/email';
import { MetricService } from '@common/server/otel';
import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../src/modules/api.module.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

type TestUser = Awaited<ReturnType<typeof testUtils.createUser>>;

describe('FamilyController (e2e)', () => {
  let app: INestApplication<App>;
  const email = { isEnabled: jest.fn(() => true), send: jest.fn(), sendBatch: jest.fn() };

  let owner: TestUser;
  let member: TestUser;

  const as = ({ session }: TestUser) => `yucca-access-token=${session.accessToken}`;

  const invite = async (from: TestUser, to: string) => {
    const { body } = await request(app.getHttpServer())
      .post('/api/family/invites')
      .set('Cookie', as(from))
      .send({ email: to })
      .expect(201);
    return { ...body, token: new URL(body.inviteUrl).searchParams.get('token') as string };
  };

  const join = (user: TestUser, token: string) =>
    request(app.getHttpServer()).post('/api/family/join').set('Cookie', as(user)).send({ token });

  const leave = (user: TestUser) =>
    request(app.getHttpServer()).post('/api/family/leave').set('Cookie', as(user)).expect(204);

  const family = async (user: TestUser) => {
    const { body } = await request(app.getHttpServer()).get('/api/family').set('Cookie', as(user)).expect(200);
    return body;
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
    owner = await testUtils.createUser('Owner', 'owner@example.com', 'owner');
    member = await testUtils.createUser('Member', 'member@example.com', 'member');
    await testUtils.setFeatureOverride(owner.user.id, 'families', true);
  });

  describe('GET /family', () => {
    it('gives every user a family of one that they own', async () => {
      await expect(family(member)).resolves.toMatchObject({
        isOwner: true,
        canInvite: true,
        members: [{ userId: member.user.id, isOwner: true, billableBytes: 0 }],
        invites: [],
        totalBillableBytes: 0,
      });
    });

    it('does not let owners with the flag turned off invite', async () => {
      await testUtils.setFeatureOverride(member.user.id, 'families', false);

      await expect(family(member)).resolves.toMatchObject({ isOwner: true, canInvite: false });
    });
  });

  describe('POST /family/invites', () => {
    it('requires the families feature', async () => {
      await testUtils.setFeatureOverride(member.user.id, 'families', false);

      await request(app.getHttpServer())
        .post('/api/family/invites')
        .set('Cookie', as(member))
        .send({ email: 'someone@example.com' })
        .expect(403);
    });

    it('creates a pending invite, emails it, and lists it for the owner', async () => {
      const { invite: created, inviteUrl } = await invite(owner, 'Someone@Example.com');

      expect(inviteUrl).toMatch(/\/family\/join\?token=[\da-f]{64}$/);
      expect(created).toMatchObject({ email: 'someone@example.com', emailSent: true });
      expect(email.send).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'someone@example.com',
          tag: 'family-invite',
          subject: expect.stringContaining('Owner'),
        }),
      );
      await expect(family(owner)).resolves.toMatchObject({ invites: [{ id: created.id, emailSent: true }] });
    });

    it('stores only a hash of the token', async () => {
      const { token } = await invite(owner, 'someone@example.com');

      const [stored] = await testUtils.getFamilyInvites('someone@example.com');
      expect(stored.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    });

    it('keeps one usable invite when the same email is invited concurrently', async () => {
      const invites = await Promise.all([invite(owner, 'someone@example.com'), invite(owner, 'someone@example.com')]);

      const previews = await Promise.all(
        invites.map(({ token }) => request(app.getHttpServer()).get('/api/family/join').query({ token })),
      );
      expect(previews.map(({ status }) => status).toSorted()).toEqual([200, 404]);
      await expect(family(owner)).resolves.toMatchObject({ invites: [expect.anything()] });
    });

    it('replaces a pending invite for the same email', async () => {
      const first = await invite(owner, 'someone@example.com');
      const second = await invite(owner, 'someone@example.com');

      await request(app.getHttpServer()).get('/api/family/join').query({ token: first.token }).expect(404);
      await expect(family(owner)).resolves.toMatchObject({ invites: [{ id: second.invite.id }] });
    });

    it('refuses to invite someone already in the family', async () => {
      const { token } = await invite(owner, 'member@example.com');
      await join(member, token).expect(204);

      await request(app.getHttpServer())
        .post('/api/family/invites')
        .set('Cookie', as(owner))
        .send({ email: 'MEMBER@example.com' })
        .expect(409);
    });

    it('reports an unsent invite when email delivery is off', async () => {
      email.isEnabled.mockReturnValueOnce(false);

      const { invite: created } = await invite(owner, 'someone@example.com');

      expect(created.emailSent).toBe(false);
      expect(email.send).not.toHaveBeenCalled();
    });
  });

  describe('GET /family/join', () => {
    it('previews a pending invite without signing in', async () => {
      const { token } = await invite(owner, 'member@example.com');

      const { body } = await request(app.getHttpServer()).get('/api/family/join').query({ token }).expect(200);
      expect(body).toMatchObject({ ownerName: 'Owner' });
    });

    it('rejects an expired invite everywhere', async () => {
      const { invite: created, token } = await invite(owner, 'member@example.com');
      await testUtils.expireFamilyInvite(created.id);

      await request(app.getHttpServer()).get('/api/family/join').query({ token }).expect(404);
      await join(member, token).expect(404);
      await expect(family(owner)).resolves.toMatchObject({ invites: [] });
    });

    it('rejects an unknown token', async () => {
      await request(app.getHttpServer()).get('/api/family/join').query({ token: 'nope' }).expect(404);
    });
  });

  describe('POST /family/join', () => {
    it('moves the member into the family, billed to the owner', async () => {
      await testUtils.setConnectionBillableBytes(owner.connection.id, 100);
      await testUtils.setConnectionBillableBytes(member.connection.id, 50);
      const { token } = await invite(owner, 'member@example.com');

      await join(member, token).expect(204);

      await expect(family(owner)).resolves.toMatchObject({
        isOwner: true,
        totalBillableBytes: 150,
        members: [
          { userId: owner.user.id, isOwner: true, billableBytes: 100 },
          { userId: member.user.id, isOwner: false, billableBytes: 50 },
        ],
      });
      await expect(family(member)).resolves.toMatchObject({
        isOwner: false,
        canInvite: false,
        invites: [],
        totalBillableBytes: null,
        members: [
          { userId: owner.user.id, billableBytes: null },
          { userId: member.user.id, billableBytes: 50 },
        ],
      });
    });

    it('accepts an invite once', async () => {
      const other = await testUtils.createUser('Other', 'other@example.com', 'other');
      const { token } = await invite(owner, 'member@example.com');

      await join(member, token).expect(204);
      await join(other, token).expect(404);
    });

    it('refuses an owner whose family has other members', async () => {
      const third = await testUtils.createUser('Third', 'third@example.com', 'third');
      await testUtils.setFeatureOverride(member.user.id, 'families', true);
      const { token: toMember } = await invite(member, 'third@example.com');
      await join(third, toMember).expect(204);

      const { token } = await invite(owner, 'member@example.com');
      await join(member, token).expect(409);
    });

    it('refuses someone already in another family', async () => {
      const other = await testUtils.createUser('Other', 'other@example.com', 'other');
      await testUtils.setFeatureOverride(other.user.id, 'families', true);
      const { token: first } = await invite(owner, 'member@example.com');
      await join(member, first).expect(204);

      const { token: second } = await invite(other, 'member@example.com');
      await join(member, second).expect(409);
    });

    it('refuses the owner joining their own family', async () => {
      const { token } = await invite(owner, 'owner2@example.com');
      await join(owner, token).expect(409);
    });
  });

  describe('leaving', () => {
    beforeEach(async () => {
      const { token } = await invite(owner, 'member@example.com');
      await join(member, token).expect(204);
    });

    it('lets a member leave into a family of their own', async () => {
      await request(app.getHttpServer()).post('/api/family/leave').set('Cookie', as(member)).expect(204);

      await expect(family(member)).resolves.toMatchObject({ isOwner: true, members: [{ userId: member.user.id }] });
      await expect(family(owner)).resolves.toMatchObject({ members: [{ userId: owner.user.id }] });
    });

    it('does not let the owner leave', async () => {
      await request(app.getHttpServer()).post('/api/family/leave').set('Cookie', as(owner)).expect(400);
    });

    it('lets the owner remove a member', async () => {
      await request(app.getHttpServer())
        .delete(`/api/family/members/${member.user.id}`)
        .set('Cookie', as(owner))
        .expect(204);

      await expect(family(member)).resolves.toMatchObject({ isOwner: true });
    });

    it('does not let a member remove anyone', async () => {
      await request(app.getHttpServer())
        .delete(`/api/family/members/${owner.user.id}`)
        .set('Cookie', as(member))
        .expect(403);
    });

    it('gives members a family of their own when the owner is deleted', async () => {
      await testUtils.deleteUserBySub('owner');

      await expect(family(member)).resolves.toMatchObject({ isOwner: true, members: [{ userId: member.user.id }] });
    });

    it('leaves no stray account when recovery races a join after the owner is deleted', async () => {
      const other = await testUtils.createUser('Other', 'other@example.com', 'other');
      await testUtils.setFeatureOverride(other.user.id, 'families', true);
      await testUtils.deleteUserBySub('owner');
      const { token } = await invite(other, 'member@example.com');

      await Promise.all([family(member), join(member, token).expect(204), family(member)]);

      expect(await testUtils.countOwnedBillingAccounts(member.user.id)).toBe(0);
      await request(app.getHttpServer()).post('/api/family/leave').set('Cookie', as(member)).expect(204);
      await expect(family(member)).resolves.toMatchObject({ isOwner: true });
    });
  });

  describe('waiting before joining again', () => {
    let token: string;

    beforeEach(async () => {
      const first = await invite(owner, 'member@example.com');
      await join(member, first.token).expect(204);
      ({ token } = await invite(owner, 'someone@example.com'));
    });

    it.each([
      ['leaving', () => leave(member)],
      [
        'being removed',
        () =>
          request(app.getHttpServer())
            .delete(`/api/family/members/${member.user.id}`)
            .set('Cookie', as(owner))
            .expect(204),
      ],
    ])('refuses to join for 30 days after %s, and says when they can', async (_, goAway) => {
      await goAway();
      const stays = await testUtils.getMembershipHistory(member.user.id);
      const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' });
      const availableAt = date.format(new Date(stays.at(-2)!.leftAt!.getTime() + 30 * 86_400_000));

      const { body } = await join(member, token).expect(409);

      expect(body.message).toBe(`You left a family in the last 30 days. You can join one again after ${availableAt}.`);
    });

    it('lets them join once 30 days have passed', async () => {
      await leave(member);
      await testUtils.moveFamilyHistoryBack(member.user.id, 29);
      await join(member, token).expect(409);

      await testUtils.moveFamilyHistoryBack(member.user.id, 1);
      await join(member, token).expect(204);
    });

    it('lets them join at once when staff have lifted the wait', async () => {
      await leave(member);
      await testUtils.liftFamilyWait(member.user.id);

      await join(member, token).expect(204);
    });

    it("does not start the wait when the owner's account was deleted", async () => {
      const other = await testUtils.createUser('Other', 'other@example.com', 'other');
      await testUtils.setFeatureOverride(other.user.id, 'families', true);
      const { token: toOther } = await invite(other, 'member@example.com');
      await testUtils.deleteUserBySub('owner');
      await family(member);

      await join(member, toOther).expect(204);
    });
  });

  describe('membership history', () => {
    it('keeps every stay, each ending as the next one starts', async () => {
      await family(member);
      const { token } = await invite(owner, 'member@example.com');
      await join(member, token).expect(204);
      await request(app.getHttpServer()).post('/api/family/leave').set('Cookie', as(member)).expect(204);

      const stays = await testUtils.getMembershipHistory(member.user.id);

      expect(stays.map(({ ownerId }) => ownerId)).toEqual([member.user.id, owner.user.id, member.user.id]);
      expect(stays.map(({ leftAt }) => leftAt)).toEqual([stays[1].joinedAt, stays[2].joinedAt, null]);
    });

    it('records a removal by the owner', async () => {
      const { token } = await invite(owner, 'member@example.com');
      await join(member, token).expect(204);
      await request(app.getHttpServer())
        .delete(`/api/family/members/${member.user.id}`)
        .set('Cookie', as(owner))
        .expect(204);

      const stays = await testUtils.getMembershipHistory(member.user.id);

      expect(stays.at(-2)).toMatchObject({ ownerId: owner.user.id, leftAt: expect.any(Date) });
      expect(stays.at(-1)).toMatchObject({ ownerId: member.user.id, leftAt: null });
    });

    it('records nothing for a refused join', async () => {
      await join(member, 'nope').expect(404);

      await expect(testUtils.getMembershipHistory(member.user.id)).resolves.toEqual([]);
    });
  });

  describe('DELETE /family/invites/:id', () => {
    it('revokes a pending invite', async () => {
      const { invite: created, token } = await invite(owner, 'member@example.com');

      await request(app.getHttpServer())
        .delete(`/api/family/invites/${created.id}`)
        .set('Cookie', as(owner))
        .expect(204);

      await join(member, token).expect(404);
    });
  });
});
