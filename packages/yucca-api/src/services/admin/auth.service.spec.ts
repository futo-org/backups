import { generateHybridJwks, JwtRepository } from '@common/server/jwt';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { adminEnv } from 'src/env.admin.js';
import { Mocks, newMocks } from '../../../test/mocks.js';
import { AuthService } from './auth.service.js';

const es256PrivateKey = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString();
const hybridPrivateKey = generateHybridJwks().privateJwk;

const newJwtRepository = (keys: { es256PrivateKey?: string; hybridPrivateKey?: string }) =>
  new JwtRepository({ ...keys, expiresIn: adminEnv.JWT_EXPIRES_IN });

const algorithmOf = (token: string) =>
  (JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString()) as { alg: string }).alg;

describe(AuthService.name, () => {
  let mocks: Mocks;
  let sut: AuthService;

  beforeEach(() => {
    mocks = newMocks();
    sut = new AuthService(
      mocks.adminOidc as never,
      newJwtRepository({ es256PrivateKey, hybridPrivateKey }),
      mocks.wideContext,
    );
  });

  it('should exist', () => {
    expect(sut).toBeDefined();
  });

  describe('authenticate', () => {
    it('should fail if missing sub cookie', async () => {
      await expect(sut.authenticate({})).rejects.toThrowErrorMatchingInlineSnapshot(`"Missing yucca-admin-sub cookie"`);
    });

    it('should fail if missing access token cookie', async () => {
      await expect(
        sut.authenticate({
          cookie: 'yucca-admin-sub=oidc-sub',
        }),
      ).rejects.toThrowErrorMatchingInlineSnapshot(`"Missing yucca-admin-access-token cookie"`);
    });

    it('should fail if user info is not returned by provider', async () => {
      await expect(
        sut.authenticate({
          cookie: 'yucca-admin-sub=oidc-sub; yucca-admin-access-token=my-token',
        }),
      ).rejects.toThrowErrorMatchingInlineSnapshot(`"Missing user info"`);
    });

    it('should return the identity if user info is found', async () => {
      const userInfo = { sub: 'oidc-sub', name: 'name', email: 'email' };
      mocks.adminOidc.fetchUserInfo.mockResolvedValue(userInfo as never);

      await expect(
        sut.authenticate({
          cookie: 'yucca-admin-sub=oidc-sub; yucca-admin-access-token=my-token',
        }),
      ).resolves.toEqual(userInfo);

      expect(mocks.adminOidc.fetchUserInfo).toHaveBeenCalledWith('my-token', 'oidc-sub');
      expect(mocks.wideContext.assignContext).toHaveBeenCalledWith({ userInfo });
    });
  });

  describe('logout', () => {
    it('forwards the end-session URL from the OIDC provider', () => {
      const url = new URL('https://idp.example/session/end');
      mocks.adminOidc.logout.mockReturnValue(url);
      expect(sut.logout()).toBe(url);
    });
  });

  describe('oidcAuthorize', () => {
    it('should forward from OIDC provider', async () => {
      const redirectTo = Symbol('Redirect URL');
      const state = Symbol('State');
      const codeVerifier = Symbol('Code Verifier');
      mocks.adminOidc.authorize.mockResolvedValue({ redirectTo: { href: redirectTo }, state, codeVerifier } as never);
      await expect(sut.oidcAuthorize()).resolves.toEqual({ redirectTo, state, codeVerifier });
    });
  });

  describe('oidcCallback', () => {
    const request = {
      protocol: 'http',
      get() {
        return 'localhost';
      },
      originalUrl: '',
      headers: {},
      query: {},
    };

    it('should fail if error in URL', async () => {
      await expect(
        sut.oidcCallback({
          ...request,
          originalUrl: '?error=abc&error_description=failure',
        } as never),
      ).rejects.toThrowErrorMatchingInlineSnapshot(`"OIDC error: failure"`);
    });

    it('should fail if missing state cookie', async () => {
      await expect(
        sut.oidcCallback({
          ...request,
        } as never),
      ).rejects.toThrowErrorMatchingInlineSnapshot(`"missing expectedState"`);
    });

    it('should fail if missing code verifier cookie', async () => {
      await expect(
        sut.oidcCallback({
          ...request,
          headers: {
            cookie: 'yucca-admin-oidc-state=state',
          },
        } as never),
      ).rejects.toThrowErrorMatchingInlineSnapshot(`"missing codeVerifier"`);
    });

    it('should fail if no id token returned from provider', async () => {
      mocks.adminOidc.callback.mockResolvedValue({ claims: () => null } as never);
      await expect(
        sut.oidcCallback({
          ...request,
          headers: {
            cookie: 'yucca-admin-oidc-state=state; yucca-admin-oidc-code-verifier=code',
          },
        } as never),
      ).rejects.toThrowErrorMatchingInlineSnapshot(`"no id token received"`);
    });

    it('should return sub and access token from successful callback', async () => {
      const claims = { sub: 'oidc-sub', name: 'name', email: 'email' };
      const accessToken = 'access-token';
      mocks.adminOidc.callback.mockResolvedValue({ claims: () => claims, access_token: accessToken } as never);

      await expect(
        sut.oidcCallback({
          ...request,
          headers: {
            cookie: 'yucca-admin-oidc-state=state; yucca-admin-oidc-code-verifier=code',
          },
        } as never),
      ).resolves.toEqual({
        redirectTo: '/',
        sub: claims.sub,
        accessToken,
      });

      expect(mocks.adminOidc.callback).toHaveBeenCalledWith(expect.any(URL), 'state', 'code');
      expect(mocks.wideContext.assignContext).toHaveBeenCalledWith({ claims });
    });
  });

  describe('cli login flow', () => {
    const verifier = 'cli-verifier-0123456789abcdef';
    const challenge = createHash('sha256').update(verifier).digest('base64url');

    it('should authenticate a Bearer token minted via cliToken', async () => {
      const code = sut.mintCliCode('oidc-sub', challenge);
      const { accessToken, sub, expiresAt } = sut.cliToken(code, verifier);

      expect(sub).toBe('oidc-sub');
      expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());

      await expect(sut.authenticate({ authorization: `Bearer ${accessToken}` })).resolves.toEqual({ sub: 'oidc-sub' });
    });

    it('should sign hybrid CLI tokens and still accept ES256 ones during the transition', async () => {
      const code = sut.mintCliCode('oidc-sub', challenge);
      const { accessToken } = sut.cliToken(code, verifier);
      const legacy = new AuthService(
        mocks.adminOidc as never,
        newJwtRepository({ es256PrivateKey }),
        mocks.wideContext,
      );
      const { accessToken: legacyToken } = legacy.cliToken(legacy.mintCliCode('oidc-sub', challenge), verifier);

      expect(algorithmOf(accessToken)).toBe('ML-DSA-65-ES384');
      expect(algorithmOf(legacyToken)).toBe('ES256');
      await expect(sut.authenticate({ authorization: `Bearer ${legacyToken}` })).resolves.toEqual({ sub: 'oidc-sub' });
    });

    it('should reject a mismatched code verifier', () => {
      const code = sut.mintCliCode('oidc-sub', challenge);
      expect(() => sut.cliToken(code, 'some-other-verifier')).toThrowErrorMatchingInlineSnapshot(
        `"code_verifier does not match code_challenge"`,
      );
    });

    it('should reject a session token used as a code and vice versa', async () => {
      const code = sut.mintCliCode('oidc-sub', challenge);
      const { accessToken } = sut.cliToken(code, verifier);

      expect(() => sut.cliToken(accessToken, verifier)).toThrowErrorMatchingInlineSnapshot(
        `"Invalid or expired CLI login code"`,
      );
      await expect(sut.authenticate({ authorization: `Bearer ${code}` })).rejects.toThrowErrorMatchingInlineSnapshot(
        `"Invalid CLI session token"`,
      );
    });

    it('should reject garbage Bearer tokens', async () => {
      await expect(sut.authenticate({ authorization: 'Bearer not-a-jwt' })).rejects.toThrowErrorMatchingInlineSnapshot(
        `"Invalid CLI session token"`,
      );
    });

    it('should validate cli login params', () => {
      expect(() => sut.parseCliLoginParams('80', 'a'.repeat(32), challenge)).toThrow('port');
      expect(() => sut.parseCliLoginParams('8000', 'bad state!', challenge)).toThrow('state');
      expect(() => sut.parseCliLoginParams('8000', 'a'.repeat(32), 'nope~')).toThrow('code_challenge');
      expect(sut.parseCliLoginParams('8000', 'a'.repeat(32), challenge)).toEqual({
        port: 8000,
        state: 'a'.repeat(32),
        codeChallenge: challenge,
      });
    });
  });
});
