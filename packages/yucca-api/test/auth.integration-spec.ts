import { MetricService } from '@common/server/otel';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { parse } from 'cookie';
import { firstValueFrom, ReplaySubject, skip } from 'rxjs';
import { env } from 'src/env.js';
import { AuthService } from 'src/services/auth.service.js';
import request from 'supertest';
import { App } from 'supertest/types';
import { controllers, imports, providers } from '../src/app.module.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

describe('AuthController (e2e)', () => {
  let app: INestApplication<App>;
  let auth: AuthService;
  let user: { id: string; name: string; email: string; sub: string };
  let session: { id: string; accessToken: string };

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

    auth = await moduleFixture.resolve(AuthService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await testUtils.resetDatabase();
    ({ user, session } = await testUtils.createUser());
  });

  describe('GET /auth', () => {
    it('fails with no auth provided', async () => {
      await request(app.getHttpServer()).get('/api/auth').expect(401);
    });

    it('responds with user details', async () => {
      await request(app.getHttpServer())
        .get('/api/auth')
        .set('Cookie', `yucca-access-token=${session.accessToken}`)
        .expect(200)
        .expect({
          id: user.id,
          name: user.name,
          email: user.email,
          sessionId: session.id,
          connectionId: null,
          features: {
            'connection-restic': false,
            'support-log-streaming': false,
            'immich-database-dump-alert': false,
            families: false,
          },
        });
    });

    it('reflects feature overrides in the auth response', async () => {
      await testUtils.setFeatureOverride(user.id, 'connection-restic', true);

      const { body } = await request(app.getHttpServer())
        .get('/api/auth')
        .set('Cookie', `yucca-access-token=${session.accessToken}`)
        .expect(200);

      expect(body.features).toEqual({
        'connection-restic': true,
        'support-log-streaming': false,
        'immich-database-dump-alert': false,
        families: false,
      });
    });

    it('rejects a disabled user with an existing session', async () => {
      await testUtils.disableUser(user.id);

      await request(app.getHttpServer())
        .get('/api/auth')
        .set('Cookie', `yucca-access-token=${session.accessToken}`)
        .expect(401);
    });
  });

  describe('GET /auth/logout', () => {
    it('fails if not authenticated', async () => {
      await request(app.getHttpServer()).get('/api/auth/logout').expect(401);
    });

    it('redirects to IdP logout', async () => {
      const { header } = await request(app.getHttpServer())
        .get('/api/auth/logout')
        .set('Cookie', `yucca-access-token=${session.accessToken}`)
        .expect(302);

      expect(header.location).toEqual(expect.stringContaining(env.OIDC_ISSUER.href));
    });

    it('IdP redirects us back', async () => {
      const { header } = await request(app.getHttpServer())
        .get('/api/auth/logout')
        .set('Cookie', `yucca-access-token=${session.accessToken}`)
        .expect(302)
        .redirects(1);

      expect(header.location).toBe(env.OIDC_LOGOUT_REDIRECT_URI);
    });
  });

  describe('GET /auth/oidc/login', () => {
    it('redirects to IdP', async () => {
      const { header } = await request(app.getHttpServer())
        .get('/api/auth/oidc/login')
        .set('Cookie', `yucca-access-token=${session.accessToken}`)
        .expect(302);

      expect(header['set-cookie']).toEqual(
        expect.arrayContaining([
          expect.stringContaining('yucca-oidc-state='),
          expect.stringContaining('yucca-oidc-code-verifier='),
        ]),
      );

      expect(header.location).toEqual(expect.stringContaining(env.OIDC_ISSUER.href));
    });

    it('redirects to redirect_uri after IdP', async () => {
      const { header } = await request(app.getHttpServer())
        .get('/api/auth/oidc/login?redirect_uri=http://example.com')
        .set('Cookie', `yucca-access-token=${session.accessToken}`)
        .expect(302);

      const redirectUrl = new URL(header.location);
      redirectUrl.pathname = '/api/form';
      redirectUrl.searchParams.set('sub', 'bar');

      const { headers } = await fetch(redirectUrl, {
        redirect: 'manual',
      });

      const callbackUrl = headers.get('location')!;
      expect(callbackUrl).toEqual(expect.stringContaining('http://localhost:36033'));
    });
  });

  describe('GET /auth/oidc/callback', () => {
    it('answers a callback without the state cookie with 400', async () => {
      await request(app.getHttpServer()).get('/api/auth/oidc/callback?code=code&state=state').expect(400);
    });

    it('answers an IdP error with 400', async () => {
      await request(app.getHttpServer()).get('/api/auth/oidc/callback?error=access_denied').expect(400);
    });

    it('should create user if not exists', async () => {
      await expect(testUtils.getUserBySub('bar')).resolves.toBeUndefined();

      const { header } = await request(app.getHttpServer()).get('/api/auth/oidc/login').expect(302);
      const cookies = parse((header['set-cookie'] as never as string[]).join('; '));

      const redirectUrl = new URL(header.location);
      redirectUrl.pathname = '/api/form';
      redirectUrl.searchParams.set('sub', 'bar');

      const { headers } = await fetch(redirectUrl, {
        redirect: 'manual',
      });

      const callbackUrl = new URL(headers.get('location')!);

      const { header: authHeader } = await request(app.getHttpServer())
        .get(callbackUrl.pathname + callbackUrl.search)
        .set('Cookie', [
          `yucca-oidc-state=${cookies['yucca-oidc-state']}`,
          `yucca-oidc-code-verifier=${cookies['yucca-oidc-code-verifier']}`,
        ])
        .expect(302);

      expect(authHeader['set-cookie']).toEqual(expect.arrayContaining([expect.stringContaining('yucca-access-token')]));
      await expect(testUtils.getUserBySub('bar')).resolves.toBeTruthy();
    });

    it('should log into existing user', async () => {
      const { header } = await request(app.getHttpServer()).get('/api/auth/oidc/login').expect(302);
      const cookies = parse((header['set-cookie'] as never as string[]).join('; '));

      const redirectUrl = new URL(header.location);
      redirectUrl.pathname = '/api/form';
      redirectUrl.searchParams.set('sub', 'foo');

      const { headers } = await fetch(redirectUrl, {
        redirect: 'manual',
      });

      const callbackUrl = new URL(headers.get('location')!);

      const { header: authHeader } = await request(app.getHttpServer())
        .get(callbackUrl.pathname + callbackUrl.search)
        .set('Cookie', [
          `yucca-oidc-state=${cookies['yucca-oidc-state']}`,
          `yucca-oidc-code-verifier=${cookies['yucca-oidc-code-verifier']}`,
        ])
        .expect(302);

      expect(authHeader['set-cookie']).toEqual(expect.arrayContaining([expect.stringContaining('yucca-access-token')]));

      const authCookies = parse((authHeader['set-cookie'] as never as string[]).join('; '));
      await expect(testUtils.getUserByAccessToken(authCookies['yucca-access-token']!)).resolves.toEqual(
        expect.objectContaining({
          id: user.id,
        }),
      );
    });

    it('refuses to log in a disabled user', async () => {
      await testUtils.disableUser(user.id);

      const { header } = await request(app.getHttpServer()).get('/api/auth/oidc/login').expect(302);
      const cookies = parse((header['set-cookie'] as never as string[]).join('; '));

      const redirectUrl = new URL(header.location);
      redirectUrl.pathname = '/api/form';
      redirectUrl.searchParams.set('sub', user.sub);

      const { headers } = await fetch(redirectUrl, {
        redirect: 'manual',
      });

      const callbackUrl = new URL(headers.get('location')!);

      await request(app.getHttpServer())
        .get(callbackUrl.pathname + callbackUrl.search)
        .set('Cookie', [
          `yucca-oidc-state=${cookies['yucca-oidc-state']}`,
          `yucca-oidc-code-verifier=${cookies['yucca-oidc-code-verifier']}`,
        ])
        .expect(401);
    });
  });

  describe('registration', () => {
    const loginCallback = async (sub: string, inviteCode?: string) => {
      const loginPath = inviteCode ? `/api/auth/oidc/login?invite_code=${inviteCode}` : '/api/auth/oidc/login';
      const { header } = await request(app.getHttpServer()).get(loginPath).expect(302);
      const cookies = parse((header['set-cookie'] as never as string[]).join('; '));

      const redirectUrl = new URL(header.location);
      redirectUrl.pathname = '/api/form';
      redirectUrl.searchParams.set('sub', sub);

      const { headers } = await fetch(redirectUrl, {
        redirect: 'manual',
      });

      const callbackUrl = new URL(headers.get('location')!);

      const cookieHeader = [
        `yucca-oidc-state=${cookies['yucca-oidc-state']}`,
        `yucca-oidc-code-verifier=${cookies['yucca-oidc-code-verifier']}`,
      ];
      if (cookies['yucca-invite-code']) {
        cookieHeader.push(`yucca-invite-code=${cookies['yucca-invite-code']}`);
      }

      return request(app.getHttpServer())
        .get(callbackUrl.pathname + callbackUrl.search)
        .set('Cookie', cookieHeader);
    };

    it('registers a new user without an invite', async () => {
      const response = await loginCallback('uninvited-user');

      expect(response.status).toBe(302);
      expect(response.header.location).toBe('/');
      await expect(testUtils.getUserBySub('uninvited-user')).resolves.toBeTruthy();
    });

    it('allows an invited email and marks the entry used', async () => {
      await testUtils.createAllowlistEntry({ email: 'allowed-user@example.test' });

      const response = await loginCallback('allowed-user');

      expect(response.status).toBe(302);
      expect(response.header.location).toBe('/');
      await expect(testUtils.getUserBySub('allowed-user')).resolves.toBeTruthy();
      await expect(testUtils.getAllowlistEntry('allowed-user@example.test')).resolves.toEqual(
        expect.objectContaining({ inviteUsed: true, inviteUsedAt: expect.any(Date) }),
      );
    });

    it('registers a staged (not yet invited) email without marking the entry used', async () => {
      await testUtils.createAllowlistEntry({ email: 'staged-user@example.test', invited: false });

      const response = await loginCallback('staged-user');

      expect(response.status).toBe(302);
      expect(response.header.location).toBe('/');
      await expect(testUtils.getUserBySub('staged-user')).resolves.toBeTruthy();
      await expect(testUtils.getAllowlistEntry('staged-user@example.test')).resolves.toEqual(
        expect.objectContaining({ inviteUsed: false }),
      );
    });

    it('redeems an invite code for a different email', async () => {
      await testUtils.createAllowlistEntry({ email: 'invitee@example.com', inviteCode: 'REDEEMME01' });

      const response = await loginCallback('code-user', 'redeemme01');

      expect(response.status).toBe(302);
      expect(response.header.location).toBe('/');
      await expect(testUtils.getUserBySub('code-user')).resolves.toBeTruthy();
      await expect(testUtils.getAllowlistEntry('invitee@example.com')).resolves.toEqual(
        expect.objectContaining({ inviteUsed: true }),
      );
    });

    it('registers a user whose invite code was already used', async () => {
      await testUtils.createAllowlistEntry({ email: 'used@example.com', inviteCode: 'USEDCODE01' });

      await loginCallback('first-code-user', 'USEDCODE01');
      const response = await loginCallback('second-code-user', 'USEDCODE01');

      expect(response.status).toBe(302);
      expect(response.header.location).toBe('/');
      await expect(testUtils.getUserBySub('second-code-user')).resolves.toBeTruthy();
    });

    describe('reusable invite codes', () => {
      it('lets several people sign up with the same code and records each redemption', async () => {
        const inviteCode = await testUtils.createInviteCode({ code: 'MEETUP-2026' });

        for (const sub of ['meetup-a', 'meetup-b', 'meetup-c']) {
          const response = await loginCallback(sub, 'meetup-2026');
          expect(response.header.location).toBe('/');
        }

        const redemptions = await testUtils.getInviteCodeRedemptions(inviteCode.id);
        expect(redemptions).toHaveLength(3);
      });

      it('stops recording redemptions once the use limit is reached', async () => {
        const inviteCode = await testUtils.createInviteCode({ code: 'TWO-SEATS', maxUses: 2 });

        await loginCallback('seat-a', 'TWO-SEATS');
        await loginCallback('seat-b', 'TWO-SEATS');
        const response = await loginCallback('seat-c', 'TWO-SEATS');

        expect(response.header.location).toBe('/');
        await expect(testUtils.getUserBySub('seat-c')).resolves.toBeTruthy();
        await expect(testUtils.getInviteCodeRedemptions(inviteCode.id)).resolves.toHaveLength(2);
      });

      it('does not count a returning user twice', async () => {
        const inviteCode = await testUtils.createInviteCode({ code: 'RETURNING', maxUses: 1 });

        await loginCallback('returning-user', 'RETURNING');
        const response = await loginCallback('returning-user', 'RETURNING');

        expect(response.header.location).toBe('/');
        await expect(testUtils.getInviteCodeRedemptions(inviteCode.id)).resolves.toHaveLength(1);
      });

      it('keeps an exhausted code exhausted after its account is deleted', async () => {
        const inviteCode = await testUtils.createInviteCode({ code: 'ONE-SEAT', maxUses: 1 });
        await loginCallback('deleted-seat', 'ONE-SEAT');

        await testUtils.deleteUserBySub('deleted-seat');
        const response = await loginCallback('next-seat', 'ONE-SEAT');

        expect(response.header.location).toBe('/');
        await expect(testUtils.getInviteCodeRedemptions(inviteCode.id)).resolves.toEqual([
          expect.objectContaining({ userId: null }),
        ]);
      });

      it('does not record a redemption for an expired code', async () => {
        const inviteCode = await testUtils.createInviteCode({
          code: 'EXPIRED-CODE',
          expiresAt: new Date(Date.now() - 1000),
        });

        const response = await loginCallback('expired-user', 'EXPIRED-CODE');

        expect(response.header.location).toBe('/');
        await expect(testUtils.getInviteCodeRedemptions(inviteCode.id)).resolves.toHaveLength(0);
      });

      it('does not record a redemption for a revoked code', async () => {
        const inviteCode = await testUtils.createInviteCode({ code: 'REVOKED-CODE', revokedAt: new Date() });

        const response = await loginCallback('revoked-user', 'REVOKED-CODE');

        expect(response.header.location).toBe('/');
        await expect(testUtils.getInviteCodeRedemptions(inviteCode.id)).resolves.toHaveLength(0);
      });

      it('never exceeds the use limit under concurrent sign-ups', async () => {
        const inviteCode = await testUtils.createInviteCode({ code: 'RACE-CODE', maxUses: 3 });

        const results = await Promise.allSettled(
          Array.from({ length: 8 }, (_, index) =>
            auth.getOrCreateUser({ sub: `racer-${index}`, email: `racer-${index}@example.com` }, 'RACE-CODE'),
          ),
        );

        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(8);
        await expect(testUtils.getInviteCodeRedemptions(inviteCode.id)).resolves.toHaveLength(3);
      });
    });
  });

  describe('ticket confirmation flow', () => {
    let repository: { id: string; name: string };

    beforeEach(async () => {
      repository = await testUtils.createRepository(user.id);
    });

    const startTicket = (accessToken: string, repositoryId: string) =>
      request(app.getHttpServer())
        .post('/api/auth/ticket')
        .set('Cookie', `yucca-access-token=${accessToken}`)
        .send({ action: 'repository.delete', repositoryId });

    const confirmAtIdp = async (redirectTo: string, sub: string) => {
      const redirectUrl = new URL(redirectTo);
      redirectUrl.pathname = '/api/form';
      redirectUrl.searchParams.set('sub', sub);

      const { headers } = await fetch(redirectUrl, { redirect: 'manual' });
      const callbackUrl = new URL(headers.get('location')!);

      return callbackUrl.pathname + callbackUrl.search;
    };

    const confirmedTicket = async () => {
      const { body } = await startTicket(session.accessToken, repository.id).expect(201);
      const callbackPath = await confirmAtIdp(body.redirectTo, user.sub);
      const { header } = await request(app.getHttpServer()).get(callbackPath).expect(302);
      const cookies = parse((header['set-cookie'] as never as string[]).join('; '));
      const token = cookies['yucca-ticket-token']!;
      const ticket = await testUtils.getTicketByToken(token);

      return { id: ticket!.id, token, location: header.location as string };
    };

    describe('POST /auth/ticket', () => {
      it('fails if not authenticated', async () => {
        await request(app.getHttpServer())
          .post('/api/auth/ticket')
          .send({ action: 'repository.delete', repositoryId: repository.id })
          .expect(401);
      });

      it('refuses a repository owned by someone else', async () => {
        const other = await testUtils.createUser('other', 'other@example.com', 'other');

        await startTicket(other.session.accessToken, repository.id).expect(404);
      });

      it('rejects an unknown action', async () => {
        await request(app.getHttpServer())
          .post('/api/auth/ticket')
          .set('Cookie', `yucca-access-token=${session.accessToken}`)
          .send({ action: 'repository.explode', repositoryId: repository.id })
          .expect(400);
      });

      it('sends the browser to the IdP demanding a fresh login', async () => {
        const { body } = await startTicket(session.accessToken, repository.id).expect(201);

        const redirectTo = new URL(body.redirectTo);
        expect(redirectTo.href).toEqual(expect.stringContaining(env.OIDC_ISSUER.href));
        expect(redirectTo.searchParams.get('prompt')).toBe('login');
        expect(redirectTo.searchParams.get('max_age')).toBe('0');
        expect(redirectTo.searchParams.get('login_hint')).toBe(user.email);
        expect(redirectTo.searchParams.get('redirect_uri')).toBe(env.OIDC_TICKET_REDIRECT_URI);
      });
    });

    describe('GET /auth/ticket/callback', () => {
      it('rejects an unknown state', async () => {
        await request(app.getHttpServer()).get('/api/auth/ticket/callback?code=code&state=unknown').expect(400);
      });

      it('rejects confirmation by a different account', async () => {
        const { body } = await startTicket(session.accessToken, repository.id).expect(201);
        const callbackPath = await confirmAtIdp(body.redirectTo, 'someone-else');

        await request(app.getHttpServer()).get(callbackPath).expect(401);
        await expect(testUtils.getPendingTicket(repository.id)).resolves.toBeTruthy();
      });

      it('activates the ticket and hands the browser its token', async () => {
        const ticket = await confirmedTicket();

        await expect(testUtils.getTicketByToken(ticket.token)).resolves.toEqual(
          expect.objectContaining({
            id: ticket.id,
            userId: user.id,
            repositoryId: repository.id,
            action: 'repository.delete',
            validAt: expect.any(Date),
            consumedAt: null,
          }),
        );
        expect(ticket.location).toBe(`/tickets/${ticket.id}`);
      });

      it('refuses to replay a callback', async () => {
        const { body } = await startTicket(session.accessToken, repository.id).expect(201);
        const callbackPath = await confirmAtIdp(body.redirectTo, user.sub);

        await request(app.getHttpServer()).get(callbackPath).expect(302);
        await request(app.getHttpServer()).get(callbackPath).expect(400);
      });
    });

    describe('GET /auth/ticket/:id', () => {
      it('fails without the ticket token cookie', async () => {
        const ticket = await confirmedTicket();

        await request(app.getHttpServer())
          .get(`/api/auth/ticket/${ticket.id}`)
          .set('Cookie', `yucca-access-token=${session.accessToken}`)
          .expect(400);
      });

      it('fails for a ticket that was never confirmed', async () => {
        await startTicket(session.accessToken, repository.id).expect(201);
        const pending = await testUtils.getPendingTicket(repository.id);

        await request(app.getHttpServer())
          .get(`/api/auth/ticket/${pending!.id}`)
          .set('Cookie', `yucca-ticket-token=${pending!.token}`)
          .expect(400);
      });

      it('describes the confirmed action and its repository', async () => {
        const ticket = await confirmedTicket();

        const { body } = await request(app.getHttpServer())
          .get(`/api/auth/ticket/${ticket.id}`)
          .set('Cookie', `yucca-ticket-token=${ticket.token}`)
          .expect(200);

        expect(body).toEqual({
          id: ticket.id,
          action: 'repository.delete',
          repositoryId: repository.id,
          repositoryName: repository.name,
          metrics: expect.any(Object),
          meter: expect.any(Object),
          connection: null,
        });
      });
    });

    describe('connection.delete', () => {
      let connection: { id: string; name: string };

      beforeEach(async () => {
        connection = await testUtils.createConnection(user.id, 'macos', 'studio');
        await testUtils.createRepositoryForConnection(user.id, connection.id, 'Studio');
      });

      const startConnectionTicket = (body: object) =>
        request(app.getHttpServer())
          .post('/api/auth/ticket')
          .set('Cookie', `yucca-access-token=${session.accessToken}`)
          .send({ action: 'connection.delete', ...body });

      it('requires a connectionId and no repositoryId', async () => {
        await startConnectionTicket({ repositoryId: repository.id }).expect(400);
        await startConnectionTicket({ connectionId: connection.id, repositoryId: repository.id }).expect(400);
      });

      it('refuses a connection owned by someone else', async () => {
        const other = await testUtils.createUser('other', 'other@example.com', 'other');

        await request(app.getHttpServer())
          .post('/api/auth/ticket')
          .set('Cookie', `yucca-access-token=${other.session.accessToken}`)
          .send({ action: 'connection.delete', connectionId: connection.id })
          .expect(404);
      });

      it('refuses a connection holding a write-only repository', async () => {
        await testUtils.createRepositoryForConnection(user.id, connection.id, 'Vault', true);

        await startConnectionTicket({ connectionId: connection.id }).expect(400);
      });

      it('describes the confirmed connection', async () => {
        const { body: started } = await startConnectionTicket({ connectionId: connection.id }).expect(201);
        const callbackPath = await confirmAtIdp(started.redirectTo, user.sub);
        const { header } = await request(app.getHttpServer()).get(callbackPath).expect(302);
        const token = parse((header['set-cookie'] as never as string[]).join('; '))['yucca-ticket-token']!;
        const ticket = await testUtils.getTicketByToken(token);

        const { body } = await request(app.getHttpServer())
          .get(`/api/auth/ticket/${ticket!.id}`)
          .set('Cookie', `yucca-ticket-token=${token}`)
          .expect(200);

        expect(body).toEqual({
          id: ticket!.id,
          action: 'connection.delete',
          repositoryId: null,
          repositoryName: null,
          metrics: null,
          connection: { id: connection.id, name: 'studio', repositoryCount: 1, sizeBytes: 0 },
        });
      });
    });
  });

  describe('GET /auth/oidc/device (SSE)', () => {
    it('completes device flow and creates user', async () => {
      const replay = new ReplaySubject<MessageEvent>();
      const subscription = auth.oidcDeviceFlowObservable().subscribe(replay);

      try {
        const startMessage = await firstValueFrom(replay);
        const start = startMessage.data as { type: string; userCode: string; verificationUri: string };
        expect(start).toEqual({
          type: 'START',
          userCode: expect.any(String),
          verificationUri: expect.any(String),
        });

        const approveUrl = new URL('/api/form/device', env.OIDC_DEVICE_ISSUER);
        approveUrl.searchParams.set('user_code', start.userCode);
        approveUrl.searchParams.set('sub', 'device-flow-user');
        await fetch(approveUrl);

        const successMessage = await firstValueFrom(replay.pipe(skip(1)));
        const success = successMessage.data as { type: string; accessToken: string; userId: string };
        expect(success).toEqual({
          type: 'SUCCESS',
          accessToken: expect.any(String),
          userId: expect.any(String),
        });

        await expect(testUtils.getUserBySub('device-flow-user')).resolves.toBeTruthy();
        await expect(testUtils.getUserByAccessToken(success.accessToken)).resolves.toEqual(
          expect.objectContaining({ sub: 'device-flow-user' }),
        );
      } finally {
        subscription.unsubscribe();
      }
    }, 15_000);
  });

  describe('device login by polling', () => {
    const authorize = async () => {
      const { body } = await request(app.getHttpServer()).post('/api/auth/oidc/device/authorize').expect(201);
      return body as { deviceCode: string; userCode: string };
    };

    const approve = async (userCode: string, sub: string) => {
      const approveUrl = new URL('/api/form/device', env.OIDC_DEVICE_ISSUER);
      approveUrl.searchParams.set('user_code', userCode);
      approveUrl.searchParams.set('sub', sub);
      await fetch(approveUrl);
    };

    const poll = async (
      path: string,
      deviceCode: string,
      connection: {
        connectionType?: string;
        connectionName?: string;
        connectionId?: string;
        repositoryIds?: string[];
      } = {},
    ) => {
      const { body } = await request(app.getHttpServer())
        .post(`/api/auth/oidc/device/${path}`)
        .send({ deviceCode, ...connection })
        .expect(200);
      return body as { status: string; accessToken: string; userId: string; reason: string };
    };

    it('returns every field the provider sends when a login starts', async () => {
      const { body } = await request(app.getHttpServer()).post('/api/auth/oidc/device/authorize').expect(201);

      expect(body).toEqual({
        deviceCode: expect.any(String),
        userCode: expect.any(String),
        verificationUri: expect.any(String),
        verificationUriComplete: expect.stringContaining('user_code='),
        expiresIn: expect.any(Number),
      });
    });

    it('reports pending until the code is approved, then creates a session', async () => {
      const { deviceCode, userCode } = await authorize();

      await expect(poll('token', deviceCode)).resolves.toEqual({ status: 'PENDING' });

      await approve(userCode, 'device-poll-user');

      const success = await poll('token', deviceCode);
      expect(success).toEqual({ status: 'SUCCESS', accessToken: expect.any(String), userId: expect.any(String) });

      await expect(testUtils.getUserByAccessToken(success.accessToken)).resolves.toEqual(
        expect.objectContaining({ sub: 'device-poll-user' }),
      );
    });

    it('confirms the user without creating a session on the identity route', async () => {
      const { deviceCode, userCode } = await authorize();
      await approve(userCode, 'device-identity-user');

      const result = await poll('identity/token', deviceCode);
      expect(result).toEqual({ status: 'SUCCESS', userId: expect.any(String) });

      await expect(testUtils.getSessionsByUserId(result.userId)).resolves.toEqual([]);
    });

    it('fails as expired when an approved code is redeemed twice', async () => {
      const { deviceCode, userCode } = await authorize();
      await approve(userCode, 'device-replay-user');
      await expect(poll('token', deviceCode)).resolves.toEqual({
        status: 'SUCCESS',
        accessToken: expect.any(String),
        userId: expect.any(String),
      });

      await expect(poll('token', deviceCode)).resolves.toEqual({ status: 'FAILURE', reason: 'EXPIRED' });
    });

    it('fails as unsupported for a connection type this server does not know', async () => {
      const { deviceCode, userCode } = await authorize();
      await approve(userCode, 'device-unsupported-type-user');
      const sessionIds = await testUtils.getSessionIds();

      await expect(poll('token', deviceCode, { connectionType: 'winamp' })).resolves.toEqual({
        status: 'FAILURE',
        reason: 'UNSUPPORTED_CONNECTION_TYPE',
      });

      await expect(testUtils.getSessionIds()).resolves.toEqual(sessionIds);
    });

    it('binds a renamed connection to the client that created it', async () => {
      const login = async () => {
        const { deviceCode, userCode } = await authorize();
        await approve(userCode, 'device-rename-user');
        const { accessToken } = await poll('token', deviceCode, {
          connectionType: 'macos',
          connectionName: 'alice-mac',
        });
        return testUtils.getUserByAccessToken(accessToken).then((user) => ({ accessToken, user: user! }));
      };

      const first = await login();
      await request(app.getHttpServer())
        .patch(`/api/connections/${first.user.connectionId}`)
        .set('Cookie', `yucca-access-token=${first.accessToken}`)
        .send({ name: 'Work laptop' })
        .expect(204);

      const second = await login();
      expect(second.user.connectionId).toBe(first.user.connectionId);

      const { body } = await request(app.getHttpServer())
        .get('/api/connections')
        .set('Cookie', `yucca-access-token=${second.accessToken}`)
        .expect(200);
      expect(body.connections).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: first.user.connectionId, name: 'Work laptop' })]),
      );
      expect(body.connections.filter((connection: { type: string }) => connection.type === 'macos')).toHaveLength(1);
    });

    describe('standalone instance re-link', () => {
      const signIn = async (connection: {
        connectionName: string;
        connectionId?: string;
        repositoryIds?: string[];
      }) => {
        const { deviceCode, userCode } = await authorize();
        await approve(userCode, 'device-relink-user');
        const { accessToken } = await poll('token', deviceCode, { connectionType: 'standalone', ...connection });
        const signedIn = await testUtils.getUserByAccessToken(accessToken);
        return { accessToken, userId: signedIn!.id, connectionId: signedIn!.connectionId! };
      };

      it('reuses the connection under its new name instead of forking a new one', async () => {
        const first = await signIn({ connectionName: '7ead4b32354b' });
        const repository = await testUtils.createRepositoryForConnection(first.userId, first.connectionId);

        const second = await signIn({ connectionName: 'standalone-7c9e6679', connectionId: first.connectionId });

        expect(second.connectionId).toBe(first.connectionId);
        await expect(testUtils.getConnectionsByUserId(first.userId)).resolves.toEqual([
          expect.objectContaining({ id: first.connectionId, clientName: 'standalone-7c9e6679', name: '7ead4b32354b' }),
        ]);
        await expect(testUtils.getRepository(repository.id)).resolves.toMatchObject({
          connectionId: first.connectionId,
        });
      });

      it('ignores a previous connection of another user', async () => {
        const other = await testUtils.createUser('other', 'other@example.com', 'other-sub');

        const signedIn = await signIn({ connectionName: 'standalone-7c9e6679', connectionId: other.connection.id });

        expect(signedIn.connectionId).not.toBe(other.connection.id);
        await expect(testUtils.getConnectionsByUserId(other.user.id)).resolves.toEqual([
          expect.objectContaining({ id: other.connection.id, clientName: 'Immich' }),
        ]);
      });

      it('merges an empty connection holding the live session into the one holding the repositories', async () => {
        const original = await signIn({ connectionName: '7ead4b32354b' });
        const repository = await testUtils.createRepositoryForConnection(original.userId, original.connectionId);
        const forked = await signIn({ connectionName: 'standalone-7c9e6679' });
        expect(forked.connectionId).not.toBe(original.connectionId);

        const repaired = await signIn({
          connectionName: 'standalone-7c9e6679',
          connectionId: forked.connectionId,
          repositoryIds: [repository.id],
        });

        expect(repaired.connectionId).toBe(original.connectionId);
        await expect(testUtils.getConnectionsByUserId(original.userId)).resolves.toEqual([
          expect.objectContaining({ id: original.connectionId, clientName: 'standalone-7c9e6679' }),
        ]);
        await expect(testUtils.getRepository(repository.id)).resolves.toMatchObject({
          connectionId: original.connectionId,
        });
        const sessions = await testUtils.getSessionsByUserId(original.userId);
        expect(sessions).toHaveLength(3);
        expect(sessions.every(({ connectionId }) => connectionId === original.connectionId)).toBe(true);
      });

      it('keeps the notification settings of a merged duplicate when the kept connection has none', async () => {
        const original = await signIn({ connectionName: '7ead4b32354b' });
        const repository = await testUtils.createRepositoryForConnection(original.userId, original.connectionId);
        const forked = await signIn({ connectionName: 'standalone-7c9e6679' });
        await testUtils.setConnectionNotificationPreferences(forked.connectionId, true);

        await signIn({
          connectionName: 'standalone-7c9e6679',
          connectionId: forked.connectionId,
          repositoryIds: [repository.id],
        });

        await expect(testUtils.getConnectionNotificationPreferences(original.connectionId)).resolves.toMatchObject({
          onSuccess: true,
        });
      });

      it('keeps the notification settings of the kept connection over those of a merged duplicate', async () => {
        const original = await signIn({ connectionName: '7ead4b32354b' });
        const repository = await testUtils.createRepositoryForConnection(original.userId, original.connectionId);
        await testUtils.setConnectionNotificationPreferences(original.connectionId, false);
        const forked = await signIn({ connectionName: 'standalone-7c9e6679' });
        await testUtils.setConnectionNotificationPreferences(forked.connectionId, true);

        await signIn({
          connectionName: 'standalone-7c9e6679',
          connectionId: forked.connectionId,
          repositoryIds: [repository.id],
        });

        await expect(testUtils.getConnectionNotificationPreferences(original.connectionId)).resolves.toMatchObject({
          onSuccess: false,
        });
      });

      it('leaves a duplicate that still holds other repositories alone', async () => {
        const original = await signIn({ connectionName: '7ead4b32354b' });
        const first = await testUtils.createRepositoryForConnection(original.userId, original.connectionId, 'First');
        const second = await testUtils.createRepositoryForConnection(original.userId, original.connectionId, 'Second');
        const forked = await signIn({ connectionName: 'standalone-7c9e6679' });
        const third = await testUtils.createRepositoryForConnection(original.userId, forked.connectionId, 'Third');
        const unrelated = await testUtils.createRepositoryForConnection(original.userId, forked.connectionId, 'Other');

        const repaired = await signIn({
          connectionName: 'standalone-7c9e6679',
          connectionId: forked.connectionId,
          repositoryIds: [first.id, second.id, third.id],
        });

        expect(repaired.connectionId).toBe(original.connectionId);
        await expect(testUtils.getConnectionsByUserId(original.userId)).resolves.toHaveLength(2);
        for (const repository of [first, second, third]) {
          await expect(testUtils.getRepository(repository.id)).resolves.toMatchObject({
            connectionId: original.connectionId,
          });
        }
        await expect(testUtils.getRepository(unrelated.id)).resolves.toMatchObject({
          connectionId: forked.connectionId,
        });
        await expect(testUtils.getUserByAccessToken(forked.accessToken)).resolves.toMatchObject({
          connectionId: forked.connectionId,
        });
      });
    });

    it('fails as expired for a device code the provider does not know', async () => {
      await expect(poll('token', 'not-a-device-code')).resolves.toEqual({ status: 'FAILURE', reason: 'EXPIRED' });
    });

    it('rejects an empty device code', async () => {
      await request(app.getHttpServer()).post('/api/auth/oidc/device/token').send({ deviceCode: '' }).expect(400);
    });
  });
});
