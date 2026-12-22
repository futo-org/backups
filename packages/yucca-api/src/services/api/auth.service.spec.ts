import { jest } from '@jest/globals';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { TicketAction } from 'src/schema/enum.js';
import { Mocks, newMocks } from '../../../test/mocks.js';
import { AuthService } from './auth.service.js';

const mockAuth: AuthDto = {
  id: 'user',
  email: 'user@example.com',
  name: 'user',
  sessionId: 'session',
  apiTokenId: null,
  scopes: null,
  connectionId: null,
  features: {},
};

const mockUser = {
  id: 'user',
  email: 'user@example.com',
  name: 'user',
  sub: 'oidc-sub',
  sessionId: 'session',
  connectionId: null,
};

const mockTicket = {
  id: 'ticket',
  token: 'ticket-token',
  oidcState: 'state',
  oidcCodeVerifier: 'verifier',
  userId: 'user',
  repositoryId: 'repository',
  action: TicketAction.DeleteRepository,
  validAt: null,
  expiresAt: new Date('2026-01-01T00:10:00Z'),
  consumedAt: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
};

describe(AuthService.name, () => {
  let mocks: Mocks;
  let sut: AuthService;
  let apiTokens: { authenticate: jest.Mock<(secret: string, ip: string | null) => Promise<AuthDto>> };

  beforeEach(() => {
    mocks = newMocks();
    apiTokens = { authenticate: jest.fn() };
    sut = new AuthService(
      mocks.logger as never,
      mocks.oidc as never,
      mocks.user as never,
      mocks.crypto,
      mocks.session as never,
      mocks.wideContext,
      mocks.connection as never,
      mocks.ticket as never,
      mocks.repository as never,
      apiTokens as never,
    );
  });

  it('should exist', () => {
    expect(sut).toBeDefined();
  });

  describe('authenticate', () => {
    it('should fail if missing access token cookie', async () => {
      await expect(sut.authenticate({})).rejects.toThrowErrorMatchingInlineSnapshot(
        `"Missing yucca-access-token cookie"`,
      );
    });

    it('should fail if access token is invalid', async () => {
      await expect(
        sut.authenticate({
          cookie: 'yucca-access-token=my-token',
        }),
      ).rejects.toThrowErrorMatchingInlineSnapshot(`"Invalid access token"`);
    });

    it('should return user if one is found', async () => {
      mocks.user.getByAccessToken.mockResolvedValue({ ...mockUser, featureOverrides: [], testingGroups: [] });
      await expect(
        sut.authenticate({
          cookie: 'yucca-access-token=my-token',
        }),
      ).resolves.toEqual({
        ...mockUser,
        apiTokenId: null,
        scopes: null,
        features: {
          'connection-restic': false,
          'support-log-streaming': false,
          'immich-database-dump-alert': false,
          families: true,
          billing: true,
          'bit-units': false,
          'speed-test': false,
        },
      });
      expect(mocks.wideContext.addContext).toHaveBeenCalledWith('customerId', mockUser.id);
    });

    it('hands an API token bearer to the API token service', async () => {
      apiTokens.authenticate.mockResolvedValue(mockAuth);

      await expect(
        sut.authenticate({ authorization: 'Bearer fbt_secret', cookie: 'yucca-access-token=my-token' }, '203.0.113.7'),
      ).resolves.toBe(mockAuth);

      expect(apiTokens.authenticate).toHaveBeenCalledWith('fbt_secret', '203.0.113.7');
      expect(mocks.user.getByAccessToken).not.toHaveBeenCalled();
    });

    it('falls back to the cookie for a bearer that is not an API token', async () => {
      mocks.user.getByAccessToken.mockResolvedValue({ ...mockUser, featureOverrides: [], testingGroups: [] });

      await sut.authenticate({ authorization: 'Bearer something-else', cookie: 'yucca-access-token=my-token' });

      expect(apiTokens.authenticate).not.toHaveBeenCalled();
      expect(mocks.user.getByAccessToken).toHaveBeenCalledWith('my-token');
    });

    it('records activity on a session not seen recently', async () => {
      mocks.user.getByAccessToken.mockResolvedValue({
        ...mockUser,
        sessionLastSeenAt: new Date(Date.now() - 600_000),
        sessionLastSeenIp: '203.0.113.7',
        featureOverrides: [],
        testingGroups: [],
      } as never);

      await sut.authenticate({ cookie: 'yucca-access-token=my-token', 'user-agent': 'Firefox' }, '203.0.113.7');

      expect(mocks.session.touch).toHaveBeenCalledWith('session', { lastSeenIp: '203.0.113.7', userAgent: 'Firefox' });
    });

    it('records activity when the session shows up from a new address', async () => {
      mocks.user.getByAccessToken.mockResolvedValue({
        ...mockUser,
        sessionLastSeenAt: new Date(),
        sessionLastSeenIp: '203.0.113.7',
        featureOverrides: [],
        testingGroups: [],
      } as never);

      await sut.authenticate({ cookie: 'yucca-access-token=my-token' }, '198.51.100.2');

      expect(mocks.session.touch).toHaveBeenCalledWith('session', { lastSeenIp: '198.51.100.2', userAgent: null });
    });

    it('skips the write for a session seen recently from the same address', async () => {
      mocks.user.getByAccessToken.mockResolvedValue({
        ...mockUser,
        sessionLastSeenAt: new Date(),
        sessionLastSeenIp: '203.0.113.7',
        featureOverrides: [],
        testingGroups: [],
      } as never);

      await sut.authenticate({ cookie: 'yucca-access-token=my-token' }, '203.0.113.7');

      expect(mocks.session.touch).not.toHaveBeenCalled();
    });

    it('should resolve feature overrides over registry defaults', async () => {
      mocks.user.getByAccessToken.mockResolvedValue({
        ...mockUser,
        featureOverrides: [{ flag: 'connection-restic', value: true }],
        testingGroups: [],
      });
      await expect(
        sut.authenticate({
          cookie: 'yucca-access-token=my-token',
        }),
      ).resolves.toEqual(
        expect.objectContaining({
          features: {
            'connection-restic': true,
            'support-log-streaming': false,
            'immich-database-dump-alert': false,
            families: true,
            billing: true,
            'bit-units': false,
            'speed-test': false,
          },
        }),
      );
    });

    it('should ignore overrides for flags not in the registry', async () => {
      mocks.user.getByAccessToken.mockResolvedValue({
        ...mockUser,
        featureOverrides: [{ flag: 'no-longer-a-flag', value: true }],
        testingGroups: [],
      });
      await expect(
        sut.authenticate({
          cookie: 'yucca-access-token=my-token',
        }),
      ).resolves.toEqual(
        expect.objectContaining({
          features: {
            'connection-restic': false,
            'support-log-streaming': false,
            'immich-database-dump-alert': false,
            families: true,
            billing: true,
            'bit-units': false,
            'speed-test': false,
          },
        }),
      );
    });
    it('should enable flags granted by a testing group unless an override says otherwise', async () => {
      mocks.user.getByAccessToken.mockResolvedValue({
        ...mockUser,
        featureOverrides: [{ flag: 'billing', value: false }],
        testingGroups: [{ stage: 'experimental', flags: [] }],
      });
      await expect(
        sut.authenticate({
          cookie: 'yucca-access-token=my-token',
        }),
      ).resolves.toEqual(
        expect.objectContaining({
          features: {
            'connection-restic': true,
            'support-log-streaming': true,
            'immich-database-dump-alert': true,
            families: true,
            billing: false,
            'bit-units': true,
            'speed-test': true,
          },
        }),
      );
    });
  });

  describe('logout', () => {
    it('should forward URL from OIDC provider', async () => {
      const redirectUrl = Symbol('Redirect URL');
      mocks.oidc.logout.mockResolvedValue(redirectUrl as never);
      await expect(sut.logout(mockAuth)).resolves.toBe(redirectUrl);
      expect(mocks.session.delete).toHaveBeenCalledWith(mockAuth.sessionId);
    });
  });

  describe('oidcAuthorize', () => {
    it('should forward from OIDC provider', async () => {
      const redirectTo = Symbol('Redirect URL');
      const state = Symbol('State');
      const codeVerifier = Symbol('Code Verifier');
      mocks.oidc.authorize.mockResolvedValue({ redirectTo: { href: redirectTo }, state, codeVerifier } as never);
      await expect(sut.oidcAuthorize()).resolves.toEqual({ redirectTo, state, codeVerifier });
    });
  });

  describe('oidcCallback', () => {
    const request = {
      protocol: 'http',
      get() {
        return 'localhost';
      },
      originalUrl: '?state=state&code=code',
      headers: {},
      query: {},
    };

    it.each([
      ['?error=access_denied&error_description=failure', 'OIDC error: failure'],
      ['?error=access_denied', 'OIDC error: access_denied'],
    ])('should reject IdP error %s as a bad request', async (originalUrl, message) => {
      const promise = sut.oidcCallback({ ...request, originalUrl } as never);
      await expect(promise).rejects.toBeInstanceOf(BadRequestException);
      await expect(promise).rejects.toThrow(message);
    });

    it('should reject a missing state cookie as a bad request', async () => {
      const promise = sut.oidcCallback({ ...request } as never);
      await expect(promise).rejects.toBeInstanceOf(BadRequestException);
      await expect(promise).rejects.toThrowErrorMatchingInlineSnapshot(`"missing expectedState"`);
      expect(mocks.oidc.callback).not.toHaveBeenCalled();
    });

    it('should reject a missing code verifier cookie as a bad request', async () => {
      const promise = sut.oidcCallback({
        ...request,
        headers: {
          cookie: 'yucca-oidc-state=state',
        },
      } as never);
      await expect(promise).rejects.toBeInstanceOf(BadRequestException);
      await expect(promise).rejects.toThrowErrorMatchingInlineSnapshot(`"missing codeVerifier"`);
      expect(mocks.oidc.callback).not.toHaveBeenCalled();
    });

    it.each(['?code=code', '?state=other&code=code'])(
      'should reject a state that does not match the cookie (%s) as a bad request',
      async (originalUrl) => {
        const promise = sut.oidcCallback({
          ...request,
          originalUrl,
          headers: {
            cookie: 'yucca-oidc-state=state; yucca-oidc-code-verifier=code',
          },
        } as never);
        await expect(promise).rejects.toBeInstanceOf(BadRequestException);
        await expect(promise).rejects.toThrowErrorMatchingInlineSnapshot(`"state mismatch"`);
        expect(mocks.oidc.callback).not.toHaveBeenCalled();
      },
    );

    it('should reject a callback without a code as a bad request', async () => {
      const promise = sut.oidcCallback({
        ...request,
        originalUrl: '?state=state',
        headers: {
          cookie: 'yucca-oidc-state=state; yucca-oidc-code-verifier=code',
        },
      } as never);
      await expect(promise).rejects.toBeInstanceOf(BadRequestException);
      await expect(promise).rejects.toThrowErrorMatchingInlineSnapshot(`"missing code"`);
      expect(mocks.oidc.callback).not.toHaveBeenCalled();
    });

    it('should keep a failed token exchange a server error', async () => {
      const failure = new Error('token endpoint unreachable');
      mocks.oidc.callback.mockRejectedValue(failure as never);
      await expect(
        sut.oidcCallback({
          ...request,
          headers: {
            cookie: 'yucca-oidc-state=state; yucca-oidc-code-verifier=code',
          },
        } as never),
      ).rejects.toBe(failure);
    });

    it('should fail if no id token returned from provider', async () => {
      await expect(
        sut.oidcCallback({
          ...request,
          headers: {
            cookie: 'yucca-oidc-state=state; yucca-oidc-code-verifier=code',
          },
        } as never),
      ).rejects.toThrowErrorMatchingInlineSnapshot(`"no id token received"`);
    });

    it('should fail if email claim missing from provider', async () => {
      mocks.oidc.callback.mockResolvedValue({
        name: 'name',
      } as never);
      await expect(
        sut.oidcCallback({
          ...request,
          headers: {
            cookie: 'yucca-oidc-state=state; yucca-oidc-code-verifier=code',
          },
        } as never),
      ).rejects.toThrowErrorMatchingInlineSnapshot(`"email is missing from claims"`);
    });

    it('should create a new user if one does not exist', async () => {
      const claims = {
        name: 'name',
        email: 'name@example.test',
      };

      const accessToken = Symbol('Access Token');

      mocks.user.getBySub.mockResolvedValue(void 0);
      mocks.user.create.mockResolvedValue(mockUser);
      mocks.oidc.callback.mockResolvedValue(claims as never);
      mocks.crypto.randomHex.mockReturnValue(accessToken as never);

      await expect(
        sut.oidcCallback({
          ...request,
          headers: {
            cookie: 'yucca-oidc-state=state; yucca-oidc-code-verifier=code',
          },
        } as never),
      ).resolves.toEqual(
        expect.objectContaining({
          accessToken,
        }),
      );

      expect(mocks.wideContext.assignContext).toHaveBeenCalledWith({ claims });
      expect(mocks.wideContext.addContext).toHaveBeenCalledWith('customerId', mockUser.id);
      expect(mocks.session.create).toHaveBeenCalledWith({
        userId: mockUser.id,
        accessToken,
        kind: 'web',
      });
    });

    it('should use existing user if it exists', async () => {
      const claims = {
        name: 'name',
        email: 'email',
      };

      const accessToken = Symbol('Access Token');

      mocks.user.getBySub.mockResolvedValue(mockUser);
      mocks.oidc.callback.mockResolvedValue(claims as never);
      mocks.crypto.randomHex.mockReturnValue(accessToken as never);

      await expect(
        sut.oidcCallback({
          ...request,
          headers: {
            cookie: 'yucca-oidc-state=state; yucca-oidc-code-verifier=code',
          },
        } as never),
      ).resolves.toEqual(
        expect.objectContaining({
          accessToken,
        }),
      );

      expect(mocks.user.update).toHaveBeenCalledWith(mockUser.id, expect.any(Object));
      expect(mocks.wideContext.assignContext).toHaveBeenCalledWith({ claims });
      expect(mocks.wideContext.addContext).toHaveBeenCalledWith('customerId', mockUser.id);
      expect(mocks.session.create).toHaveBeenCalledWith({
        userId: mockUser.id,
        accessToken,
        kind: 'web',
      });
    });
  });

  describe('oidcDeviceFlow', () => {
    const claims = { sub: 'oidc-sub', name: 'name', email: 'user@example.com' };
    const accessToken = 'device-token';

    beforeEach(() => {
      mocks.oidc.deviceFlow.mockResolvedValue({
        userCode: 'CODE',
        verificationUri: 'http://verify',
        claims: Promise.resolve(claims),
      } as never);
      mocks.user.getBySub.mockResolvedValue({ ...mockUser, disabled: false } as never);
      mocks.crypto.randomHex.mockReturnValue(accessToken);
      mocks.connection.getOrCreateDefault.mockResolvedValue({ id: 'default-connection' } as never);
    });

    it('binds the default connection for legacy clients (no connection params)', async () => {
      await expect(sut.oidcDeviceFlow(jest.fn())).resolves.toEqual({ accessToken, userId: mockUser.id });

      expect(mocks.connection.getOrCreateDefault).toHaveBeenCalledWith(mockUser.id);
      expect(mocks.connection.touchLastSeen).toHaveBeenCalledWith('default-connection');
      expect(mocks.session.create).toHaveBeenCalledWith({
        userId: mockUser.id,
        accessToken,
        connectionId: 'default-connection',
        kind: 'device',
      });
    });

    it('rejects a restic connection without the connection-restic flag', async () => {
      await expect(sut.oidcDeviceFlow(jest.fn(), 'restic', 'my-laptop')).rejects.toThrowErrorMatchingInlineSnapshot(
        `"Feature 'connection-restic' is not enabled for this account"`,
      );
      expect(mocks.session.create).not.toHaveBeenCalled();
    });

    it('binds a named immich instance for everyone (no flag needed)', async () => {
      mocks.connection.getByUserTypeClientName.mockResolvedValue(void 0);
      mocks.connection.create.mockResolvedValue({ id: 'immich-home' } as never);

      await expect(sut.oidcDeviceFlow(jest.fn(), 'immich', 'home-server')).resolves.toEqual({
        accessToken,
        userId: mockUser.id,
      });

      expect(mocks.connection.create).toHaveBeenCalledWith({
        userId: mockUser.id,
        type: 'immich',
        name: 'home-server',
      });
      expect(mocks.session.create).toHaveBeenCalledWith(
        expect.objectContaining({ connectionId: 'immich-home', kind: 'device' }),
      );
    });

    it('binds a standalone instance for everyone (no flag needed)', async () => {
      mocks.connection.getByUserTypeClientName.mockResolvedValue(void 0);
      mocks.connection.create.mockResolvedValue({ id: 'standalone-nas' } as never);

      await expect(sut.oidcDeviceFlow(jest.fn(), 'standalone', 'nas')).resolves.toEqual({
        accessToken,
        userId: mockUser.id,
      });

      expect(mocks.connection.create).toHaveBeenCalledWith({
        userId: mockUser.id,
        type: 'standalone',
        name: 'nas',
      });
      expect(mocks.session.create).toHaveBeenCalledWith(
        expect.objectContaining({ connectionId: 'standalone-nas', kind: 'device' }),
      );
    });

    it('creates a restic connection instance when connection-restic is on', async () => {
      mocks.user.getFeatureOverrides.mockResolvedValue([{ flag: 'connection-restic', value: true }]);
      mocks.connection.getByUserTypeClientName.mockResolvedValue(void 0);
      mocks.connection.create.mockResolvedValue({ id: 'restic-connection' } as never);

      await expect(sut.oidcDeviceFlow(jest.fn(), 'restic', 'my-laptop')).resolves.toEqual({
        accessToken,
        userId: mockUser.id,
      });

      expect(mocks.connection.create).toHaveBeenCalledWith({ userId: mockUser.id, type: 'restic', name: 'my-laptop' });
      expect(mocks.session.create).toHaveBeenCalledWith(
        expect.objectContaining({ connectionId: 'restic-connection', kind: 'device' }),
      );
    });

    it('reuses an existing connection instance by (type, client name)', async () => {
      mocks.user.getFeatureOverrides.mockResolvedValue([{ flag: 'connection-restic', value: true }]);
      mocks.connection.getByUserTypeClientName.mockResolvedValue({ id: 'existing-restic' } as never);

      await expect(sut.oidcDeviceFlow(jest.fn(), 'restic', 'my-laptop')).resolves.toEqual({
        accessToken,
        userId: mockUser.id,
      });

      expect(mocks.connection.create).not.toHaveBeenCalled();
      expect(mocks.session.create).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'existing-restic' }));
    });

    it('rejects unknown connection types', async () => {
      await expect(sut.oidcDeviceFlow(jest.fn(), 'winamp')).rejects.toThrowErrorMatchingInlineSnapshot(
        `"Unknown connection type 'winamp'"`,
      );
    });
  });

  describe('oidcDeviceAuthorize', () => {
    it('returns every field of the provider response', async () => {
      mocks.oidc.initiateDeviceCode.mockResolvedValue({
        device_code: 'device-code',
        user_code: 'ABCD-EFGH',
        verification_uri: 'https://idp.test/device',
        verification_uri_complete: 'https://idp.test/device?user_code=ABCD-EFGH',
        expires_in: 300,
        interval: 5,
      });

      await expect(sut.oidcDeviceAuthorize()).resolves.toEqual({
        deviceCode: 'device-code',
        userCode: 'ABCD-EFGH',
        verificationUri: 'https://idp.test/device',
        verificationUriComplete: 'https://idp.test/device?user_code=ABCD-EFGH',
        expiresIn: 300,
        interval: 5,
      });
    });

    it('leaves the optional fields unset when the provider omits them', async () => {
      mocks.oidc.initiateDeviceCode.mockResolvedValue({
        device_code: 'device-code',
        user_code: 'ABCD-EFGH',
        verification_uri: 'https://idp.test/device',
        expires_in: 300,
      });

      const start = await sut.oidcDeviceAuthorize();

      expect(start.verificationUriComplete).toBeUndefined();
      expect(start.interval).toBeUndefined();
    });
  });

  describe('oidcDeviceToken', () => {
    const claims = { sub: 'oidc-sub', name: 'name', email: 'user@example.com' };
    const accessToken = 'device-token';

    beforeEach(() => {
      mocks.user.getBySub.mockResolvedValue({ ...mockUser, disabled: false } as never);
      mocks.crypto.randomHex.mockReturnValue(accessToken);
      mocks.connection.getOrCreateDefault.mockResolvedValue({ id: 'default-connection' } as never);
    });

    it('reports pending without creating a session while the user has not approved', async () => {
      mocks.oidc.pollDeviceCode.mockResolvedValue({ status: 'pending' });

      await expect(sut.oidcDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({ status: 'PENDING' });

      expect(mocks.oidc.pollDeviceCode).toHaveBeenCalledWith('device-code');
      expect(mocks.session.create).not.toHaveBeenCalled();
    });

    it('tells the client to slow down when the provider asks it to', async () => {
      mocks.oidc.pollDeviceCode.mockResolvedValue({ status: 'slow_down' });

      await expect(sut.oidcDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({ status: 'SLOW_DOWN' });
    });

    it('fails as expired when the device code is no longer valid', async () => {
      mocks.oidc.pollDeviceCode.mockResolvedValue({ status: 'expired' });

      await expect(sut.oidcDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'FAILURE',
        reason: 'EXPIRED',
      });
    });

    it('fails as access denied when the user rejects the login', async () => {
      mocks.oidc.pollDeviceCode.mockResolvedValue({ status: 'denied' });

      await expect(sut.oidcDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'FAILURE',
        reason: 'ACCESS_DENIED',
      });
    });

    it.each(['immich', 'linux'])('creates a device session bound to a %s connection once approved', async (type) => {
      mocks.oidc.pollDeviceCode.mockResolvedValue({ status: 'complete', claims } as never);
      mocks.connection.getByUserTypeClientName.mockResolvedValue(void 0);
      mocks.connection.create.mockResolvedValue({ id: 'home-connection' } as never);

      await expect(
        sut.oidcDeviceToken({ deviceCode: 'device-code', connectionType: type, connectionName: 'home-server' }),
      ).resolves.toEqual({ status: 'SUCCESS', accessToken, userId: mockUser.id });

      expect(mocks.connection.create).toHaveBeenCalledWith({ userId: mockUser.id, type, name: 'home-server' });
      expect(mocks.session.create).toHaveBeenCalledWith({
        userId: mockUser.id,
        accessToken,
        connectionId: 'home-connection',
        kind: 'device',
      });
    });

    it('fails as feature not enabled for a restic connection without the flag', async () => {
      mocks.oidc.pollDeviceCode.mockResolvedValue({ status: 'complete', claims } as never);

      await expect(
        sut.oidcDeviceToken({ deviceCode: 'device-code', connectionType: 'restic', connectionName: 'my-laptop' }),
      ).resolves.toEqual({ status: 'FAILURE', reason: 'FEATURE_NOT_ENABLED' });
      expect(mocks.session.create).not.toHaveBeenCalled();
    });

    it('fails as unsupported for a connection type this server does not know', async () => {
      mocks.oidc.pollDeviceCode.mockResolvedValue({ status: 'complete', claims } as never);

      await expect(
        sut.oidcDeviceToken({ deviceCode: 'device-code', connectionType: 'winamp', connectionName: 'my-laptop' }),
      ).resolves.toEqual({ status: 'FAILURE', reason: 'UNSUPPORTED_CONNECTION_TYPE' });
      expect(mocks.session.create).not.toHaveBeenCalled();
    });

    it('fails as unknown when the provider errors', async () => {
      mocks.oidc.pollDeviceCode.mockRejectedValue(new Error('provider unreachable'));

      await expect(sut.oidcDeviceToken({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'FAILURE',
        reason: 'UNKNOWN',
      });
    });
  });

  describe('oidcDeviceIdentity', () => {
    it('returns the user without creating a session once approved', async () => {
      mocks.oidc.pollDeviceCode.mockResolvedValue({
        status: 'complete',
        claims: { sub: 'oidc-sub', name: 'name', email: 'user@example.com' },
      } as never);
      mocks.user.getBySub.mockResolvedValue({ ...mockUser, disabled: false } as never);

      await expect(sut.oidcDeviceIdentity({ deviceCode: 'device-code' })).resolves.toEqual({
        status: 'SUCCESS',
        userId: mockUser.id,
      });
      expect(mocks.session.create).not.toHaveBeenCalled();
    });
  });

  describe('getOrCreateUser', () => {
    const claims = {
      sub: 'new-sub',
      name: 'name',
      email: 'New@Example.com',
    };

    const entry = {
      id: 'entry',
      email: 'new@example.com',
      inviteCode: 'CODE123456',
      invited: true,
      inviteUsed: false,
      inviteUsedAt: null,
      createdAt: new Date(),
    };

    beforeEach(() => {
      mocks.user.getBySub.mockResolvedValue(void 0);
      mocks.user.create.mockResolvedValue(mockUser);
    });

    it('should register a new user without an invite', async () => {
      await expect(sut.getOrCreateUser(claims)).resolves.toBe(mockUser);

      expect(mocks.user.create).toHaveBeenCalledWith({ sub: claims.sub, name: claims.name, email: claims.email });
      expect(mocks.inviteCode.recordRedemption).not.toHaveBeenCalled();
    });

    it('should not create a connection until a device signs in', async () => {
      await sut.getOrCreateUser(claims);

      expect(mocks.connection.getOrCreateDefault).not.toHaveBeenCalled();
      expect(mocks.connection.create).not.toHaveBeenCalled();
    });

    it('should allow a new user with an invited allowlist entry and mark it used', async () => {
      mocks.userAllowlist.getByEmail.mockResolvedValue(entry);
      mocks.userAllowlist.markUsed.mockResolvedValue({ id: entry.id });

      await expect(sut.getOrCreateUser(claims)).resolves.toBe(mockUser);

      expect(mocks.userAllowlist.getByEmail).toHaveBeenCalledWith('new@example.com');
      expect(mocks.userAllowlist.markUsed).toHaveBeenCalledWith(entry.id);
    });

    it('should not mark an already-used allowlist entry again', async () => {
      mocks.userAllowlist.getByEmail.mockResolvedValue({ ...entry, inviteUsed: true });

      await expect(sut.getOrCreateUser(claims)).resolves.toBe(mockUser);

      expect(mocks.userAllowlist.markUsed).not.toHaveBeenCalled();
    });

    it('should not mark an allowlist entry that is only staged', async () => {
      mocks.userAllowlist.getByEmail.mockResolvedValue({ ...entry, invited: false });

      await expect(sut.getOrCreateUser(claims)).resolves.toBe(mockUser);

      expect(mocks.userAllowlist.markUsed).not.toHaveBeenCalled();
    });

    it('should allow a new user with a valid invite code and mark it used', async () => {
      mocks.userAllowlist.consumeInviteCode.mockResolvedValue({ id: entry.id });

      await expect(sut.getOrCreateUser(claims, 'code123456')).resolves.toBe(mockUser);

      expect(mocks.userAllowlist.consumeInviteCode).toHaveBeenCalledWith('CODE123456');
      expect(mocks.userAllowlist.markUsed).not.toHaveBeenCalled();
    });

    it('should allow a new user with a reusable invite code and record the redemption', async () => {
      mocks.inviteCode.claim.mockResolvedValue('reusable-code-id');

      await expect(sut.getOrCreateUser(claims, ' meetup2026 ')).resolves.toBe(mockUser);

      expect(mocks.userAllowlist.consumeInviteCode).toHaveBeenCalledWith('MEETUP2026');
      expect(mocks.inviteCode.claim).toHaveBeenCalledWith('MEETUP2026');
      expect(mocks.inviteCode.recordRedemption).toHaveBeenCalledWith('reusable-code-id', mockUser.id);
    });

    it('should prefer a single-use invite code over a reusable one', async () => {
      mocks.userAllowlist.consumeInviteCode.mockResolvedValue({ id: entry.id });

      await expect(sut.getOrCreateUser(claims, 'CODE123456')).resolves.toBe(mockUser);

      expect(mocks.inviteCode.claim).not.toHaveBeenCalled();
      expect(mocks.inviteCode.recordRedemption).not.toHaveBeenCalled();
    });

    it('should register without a redemption when the invite code is used up, expired or revoked', async () => {
      mocks.inviteCode.claim.mockResolvedValue(undefined);

      await expect(sut.getOrCreateUser(claims, 'MEETUP2026')).resolves.toBe(mockUser);

      expect(mocks.inviteCode.recordRedemption).not.toHaveBeenCalled();
    });

    it('should not record a redemption for an existing user', async () => {
      mocks.user.getBySub.mockResolvedValue(mockUser);

      await expect(sut.getOrCreateUser(claims, 'MEETUP2026')).resolves.toEqual(mockUser);

      expect(mocks.inviteCode.claim).not.toHaveBeenCalled();
      expect(mocks.inviteCode.recordRedemption).not.toHaveBeenCalled();
    });

    it('should let an existing user log in regardless of the allowlist', async () => {
      mocks.user.getBySub.mockResolvedValue(mockUser);

      await expect(sut.getOrCreateUser(claims)).resolves.toEqual(mockUser);

      expect(mocks.userAllowlist.getByEmail).not.toHaveBeenCalled();
      expect(mocks.user.update).toHaveBeenCalledWith(mockUser.id, { name: claims.name, email: claims.email });
    });

    it('should use the given and family name when the name claim is missing', async () => {
      await sut.getOrCreateUser({ sub: claims.sub, given_name: 'Given', family_name: 'Family', email: claims.email });

      expect(mocks.user.create).toHaveBeenCalledWith({ sub: claims.sub, name: 'Given Family', email: claims.email });
    });

    it('should use the email when the name claims are blank', async () => {
      await sut.getOrCreateUser({ sub: claims.sub, name: ' ', given_name: '', email: claims.email });

      expect(mocks.user.create).toHaveBeenCalledWith({ sub: claims.sub, name: claims.email, email: claims.email });
    });

    describe('family invites', () => {
      const familyInvite = {
        id: 'family-invite',
        billingAccountId: 'family',
        email: 'new@example.com',
        expiresAt: new Date(Date.now() + 60_000),
        ownerName: 'Owner',
      };

      beforeEach(() => {
        mocks.crypto.sha256Hex.mockImplementation((value) => `hash:${value}`);
      });

      it('moves a new user with a pending family invite into the family', async () => {
        mocks.billingAccount.getPendingInviteByTokenHash.mockResolvedValue(familyInvite);

        await expect(sut.getOrCreateUser(claims, undefined, undefined, 'token')).resolves.toEqual({
          ...mockUser,
          joinedFamily: true,
        });

        expect(mocks.billingAccount.getPendingInviteByTokenHash).toHaveBeenCalledWith('hash:token', {
          forUpdate: true,
        });
        expect(mocks.userAllowlist.getByEmail).not.toHaveBeenCalled();
        expect(mocks.billingAccount.markInviteAccepted).toHaveBeenCalledWith(familyInvite.id, mockUser.id);
        expect(mocks.billingAccount.moveMember).toHaveBeenCalledWith(mockUser.id, familyInvite.billingAccountId);
      });

      it('registers a new user outside the family when the family invite is no longer pending', async () => {
        mocks.billingAccount.getPendingInviteByTokenHash.mockResolvedValue(void 0);

        await expect(sut.getOrCreateUser(claims, undefined, undefined, 'token')).resolves.toBe(mockUser);

        expect(mocks.billingAccount.markInviteAccepted).not.toHaveBeenCalled();
        expect(mocks.billingAccount.moveMember).not.toHaveBeenCalled();
      });

      it('ignores the family invite for an existing user', async () => {
        mocks.user.getBySub.mockResolvedValue(mockUser);

        await expect(sut.getOrCreateUser(claims, undefined, undefined, 'token')).resolves.toBe(mockUser);

        expect(mocks.billingAccount.getPendingInviteByTokenHash).not.toHaveBeenCalled();
        expect(mocks.billingAccount.getOrCreateMembership).toHaveBeenCalledWith(mockUser.id);
      });
    });

    describe('discord invites', () => {
      const inviteRequest = {
        id: 'request-id',
        code: 'token',
        allowlistId: 'entry',
        discordUserId: '123456789',
        discordUsername: 'someone',
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
      };

      it('should allow a new user with a valid discord invite, link the account, and mark the claim used', async () => {
        mocks.discord.consumeInviteRequest.mockResolvedValue(inviteRequest);

        await expect(sut.getOrCreateUser(claims, undefined, 'token')).resolves.toBe(mockUser);

        expect(mocks.discord.consumeInviteRequest).toHaveBeenCalledWith('token');
        expect(mocks.userAllowlist.getByEmail).not.toHaveBeenCalled();
        expect(mocks.discord.linkDirect).toHaveBeenCalledWith(mockUser.id, '123456789', 'someone');
        expect(mocks.userAllowlist.markUsed).not.toHaveBeenCalled();
      });

      it('should register without linking discord when the invite was already used or revoked', async () => {
        mocks.discord.consumeInviteRequest.mockResolvedValue(void 0);

        await expect(sut.getOrCreateUser(claims, undefined, 'token')).resolves.toBe(mockUser);

        expect(mocks.discord.linkDirect).not.toHaveBeenCalled();
      });

      it('should link an existing user who redeems a discord invite', async () => {
        mocks.user.getBySub.mockResolvedValue(mockUser);
        mocks.discord.consumeInviteRequest.mockResolvedValue(inviteRequest);

        await expect(sut.getOrCreateUser(claims, undefined, 'token')).resolves.toEqual(mockUser);

        expect(mocks.discord.linkDirect).toHaveBeenCalledWith(mockUser.id, '123456789', 'someone');
        expect(mocks.userAllowlist.markUsed).not.toHaveBeenCalled();
      });
    });
  });

  describe('createTicket', () => {
    const dto = { action: TicketAction.DeleteRepository, repositoryId: 'repository' };

    it('should refuse a repository owned by someone else', async () => {
      mocks.repository.find.mockResolvedValue({ id: 'repository', userId: 'someone-else' } as never);

      await expect(sut.createTicket(mockAuth, dto)).rejects.toThrow(NotFoundException);
      expect(mocks.ticket.create).not.toHaveBeenCalled();
    });

    it('should refuse an unknown repository', async () => {
      mocks.repository.find.mockResolvedValue(undefined);

      await expect(sut.createTicket(mockAuth, dto)).rejects.toThrow(NotFoundException);
      expect(mocks.ticket.create).not.toHaveBeenCalled();
    });

    it('should store a pending ticket and send the browser to the IdP', async () => {
      mocks.repository.find.mockResolvedValue({ id: 'repository', userId: mockAuth.id } as never);
      mocks.crypto.randomHex.mockReturnValue('random');
      mocks.oidc.authorizeTicket.mockResolvedValue({ redirectTo: new URL('https://idp.example.test/authorize') });

      await expect(sut.createTicket(mockAuth, dto)).resolves.toEqual({
        redirectTo: 'https://idp.example.test/authorize',
      });

      expect(mocks.ticket.create).toHaveBeenCalledWith({
        token: 'random',
        oidcState: 'random',
        oidcCodeVerifier: expect.any(String),
        userId: mockAuth.id,
        repositoryId: 'repository',
        action: TicketAction.DeleteRepository,
        expiresAt: expect.any(Date),
      });
      expect(mocks.oidc.authorizeTicket).toHaveBeenCalledWith('random', expect.any(String), mockAuth.email);
    });

    describe('connection.delete', () => {
      const connectionDto = { action: TicketAction.DeleteConnection, connectionId: 'connection' };

      it('should refuse a connection owned by someone else', async () => {
        mocks.connection.getById.mockResolvedValue({ id: 'connection', userId: 'someone-else' } as never);

        await expect(sut.createTicket(mockAuth, connectionDto)).rejects.toThrow(NotFoundException);
        expect(mocks.ticket.create).not.toHaveBeenCalled();
      });

      it('should refuse a connection holding write-only repositories', async () => {
        mocks.connection.getById.mockResolvedValue({ id: 'connection', userId: mockAuth.id } as never);
        mocks.connection.hasWriteOnceRepositories.mockResolvedValue(true);

        await expect(sut.createTicket(mockAuth, connectionDto)).rejects.toThrow(BadRequestException);
        expect(mocks.ticket.create).not.toHaveBeenCalled();
      });

      it('should store a pending ticket bound to the connection', async () => {
        mocks.connection.getById.mockResolvedValue({ id: 'connection', userId: mockAuth.id } as never);
        mocks.connection.hasWriteOnceRepositories.mockResolvedValue(false);
        mocks.oidc.authorizeTicket.mockResolvedValue({ redirectTo: new URL('https://idp.example.test/authorize') });

        await sut.createTicket(mockAuth, connectionDto);

        expect(mocks.ticket.create).toHaveBeenCalledWith(
          expect.objectContaining({ connectionId: 'connection', action: TicketAction.DeleteConnection }),
        );
        expect(mocks.repository.find).not.toHaveBeenCalled();
      });
    });
  });

  describe('ticketCallback', () => {
    const request = { originalUrl: '/api/auth/ticket/callback?code=code&state=state' };

    beforeEach(() => {
      mocks.ticket.getPending.mockResolvedValue(mockTicket);
      mocks.oidc.callbackTicket.mockResolvedValue({
        claims: { sub: mockUser.sub, auth_time: mockTicket.createdAt.getTime() / 1000 + 1 } as never,
        accessToken: 'access-token',
      });
      mocks.user.getBySub.mockResolvedValue(mockUser as never);
      mocks.oidc.revoke.mockResolvedValue();
    });

    it('should fail if error in URL', async () => {
      await expect(
        sut.ticketCallback({ originalUrl: '?error=abc&error_description=failure' } as never),
      ).rejects.toThrowErrorMatchingInlineSnapshot(`"OIDC error: failure"`);
    });

    it('should fail if state is missing', async () => {
      await expect(
        sut.ticketCallback({ originalUrl: '?code=code' } as never),
      ).rejects.toThrowErrorMatchingInlineSnapshot(`"missing state"`);
    });

    it('should fail if no pending ticket matches the state', async () => {
      mocks.ticket.getPending.mockResolvedValue(void 0);

      await expect(sut.ticketCallback(request as never)).rejects.toThrowErrorMatchingInlineSnapshot(
        `"Confirmation flow has expired"`,
      );
      expect(mocks.oidc.callbackTicket).not.toHaveBeenCalled();
    });

    it('should fail if the id token carries no auth_time', async () => {
      mocks.oidc.callbackTicket.mockResolvedValue({
        claims: { sub: mockUser.sub } as never,
        accessToken: 'access-token',
      });

      await expect(sut.ticketCallback(request as never)).rejects.toThrowErrorMatchingInlineSnapshot(
        `"no id token with auth_time received"`,
      );
    });

    it('should fail if the IdP session predates the ticket', async () => {
      mocks.oidc.callbackTicket.mockResolvedValue({
        claims: { sub: mockUser.sub, auth_time: mockTicket.createdAt.getTime() / 1000 - 60 } as never,
        accessToken: 'access-token',
      });

      await expect(sut.ticketCallback(request as never)).rejects.toThrowErrorMatchingInlineSnapshot(
        `"Session is older than ticket"`,
      );
      expect(mocks.ticket.activate).not.toHaveBeenCalled();
    });

    it('should fail if a different account confirmed', async () => {
      mocks.user.getBySub.mockResolvedValue({ ...mockUser, id: 'someone-else' } as never);

      await expect(sut.ticketCallback(request as never)).rejects.toThrowErrorMatchingInlineSnapshot(
        `"Signed in as a different account"`,
      );
      expect(mocks.ticket.activate).not.toHaveBeenCalled();
    });

    it('should activate the ticket and revoke the IdP token', async () => {
      await expect(sut.ticketCallback(request as never)).resolves.toEqual({
        token: mockTicket.token,
        redirectTo: `/tickets/${mockTicket.id}`,
      });

      expect(mocks.oidc.callbackTicket).toHaveBeenCalledWith(expect.any(URL), 'state', mockTicket.oidcCodeVerifier);
      expect(mocks.oidc.revoke).toHaveBeenCalledWith('access-token');
      expect(mocks.ticket.activate).toHaveBeenCalledWith(mockTicket.id);
    });

    it('should still activate when revocation fails', async () => {
      mocks.oidc.revoke.mockRejectedValue(new Error('revocation unavailable'));

      await expect(sut.ticketCallback(request as never)).resolves.toEqual(
        expect.objectContaining({ token: mockTicket.token }),
      );

      expect(mocks.logger.warn).toHaveBeenCalled();
      expect(mocks.ticket.activate).toHaveBeenCalledWith(mockTicket.id);
    });
  });

  describe('getTicket', () => {
    it('should fail if no active ticket matches the cookie', async () => {
      mocks.ticket.getActive.mockResolvedValue(void 0);

      await expect(sut.getTicket(mockTicket.id, {})).rejects.toThrowErrorMatchingInlineSnapshot(
        `"Confirmation flow has expired"`,
      );
      expect(mocks.ticket.getActive).toHaveBeenCalledWith(mockTicket.id, '');
    });

    const activeTicket = {
      id: mockTicket.id,
      action: TicketAction.DeleteRepository,
      repositoryId: 'repository',
      repositoryName: 'Laptop',
      metrics: { sizeBytes: 5 },
      meter: { sizeBytes: 6 },
      connectionId: null,
      connectionName: null,
      connectionSizeBytes: null,
      connectionRepositoryCount: null,
    };

    it('should return the repository ticket matching the cookie', async () => {
      mocks.ticket.getActive.mockResolvedValue(activeTicket as never);

      await expect(sut.getTicket(mockTicket.id, { cookie: 'yucca-ticket-token=secret' })).resolves.toEqual({
        id: mockTicket.id,
        action: TicketAction.DeleteRepository,
        repositoryId: 'repository',
        repositoryName: 'Laptop',
        metrics: { sizeBytes: 5 },
        meter: { sizeBytes: 6 },
        connection: null,
      });
      expect(mocks.ticket.getActive).toHaveBeenCalledWith(mockTicket.id, 'secret');
    });

    it('should describe the connection of a connection ticket', async () => {
      mocks.ticket.getActive.mockResolvedValue({
        ...activeTicket,
        action: TicketAction.DeleteConnection,
        repositoryId: null,
        repositoryName: null,
        connectionId: 'connection',
        connectionName: 'studio',
        connectionSizeBytes: '2048',
        connectionRepositoryCount: '2',
      } as never);

      await expect(sut.getTicket(mockTicket.id, { cookie: 'yucca-ticket-token=secret' })).resolves.toEqual({
        id: mockTicket.id,
        action: TicketAction.DeleteConnection,
        repositoryId: null,
        repositoryName: null,
        metrics: null,
        connection: { id: 'connection', name: 'studio', repositoryCount: 2, sizeBytes: 2048 },
      });
    });
  });

  describe('spendTicket', () => {
    it('should fail if the ticket cannot be spent', async () => {
      mocks.ticket.spend.mockResolvedValue(void 0);

      await expect(
        sut.spendTicket(TicketAction.DeleteRepository, { repositoryId: 'repository' }, mockTicket.id, {}),
      ).rejects.toThrowErrorMatchingInlineSnapshot(`"Action 'repository.delete' has not been confirmed"`);
    });

    it('should consume the ticket bound to the action and repository', async () => {
      mocks.ticket.spend.mockResolvedValue(mockTicket);

      await expect(
        sut.spendTicket(TicketAction.DeleteRepository, { repositoryId: 'repository' }, mockTicket.id, {
          cookie: 'yucca-ticket-token=secret',
        }),
      ).resolves.toBe(mockTicket);

      expect(mocks.ticket.spend).toHaveBeenCalledWith(mockTicket.id, 'secret', TicketAction.DeleteRepository, {
        repositoryId: 'repository',
      });
    });
  });
});
