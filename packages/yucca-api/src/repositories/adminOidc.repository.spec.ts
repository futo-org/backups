import { jest } from '@jest/globals';
import * as client from 'openid-client';
import { AdminOidcRepository } from './adminOidc.repository.js';

const issuer = 'https://idp.test';

describe(AdminOidcRepository.name, () => {
  let sut: AdminOidcRepository;
  let fetchMock: jest.Mock<typeof fetch>;

  beforeEach(() => {
    sut = new AdminOidcRepository();
    Object.assign(sut, {
      config: new client.Configuration({ issuer, userinfo_endpoint: `${issuer}/userinfo` }, 'client', 'secret'),
    });
    fetchMock = jest.fn<typeof fetch>();
    globalThis.fetch = fetchMock;
  });

  describe('fetchUserInfo', () => {
    it('should return the user info', async () => {
      fetchMock.mockResolvedValue(Response.json({ sub: 'oidc-sub', email: 'a@futo.org' }));

      await expect(sut.fetchUserInfo('token', 'oidc-sub')).resolves.toEqual({ sub: 'oidc-sub', email: 'a@futo.org' });
    });

    it('should return nothing when the IdP rejects an expired access token', async () => {
      fetchMock.mockResolvedValue(new Response(null, { status: 401 }));

      await expect(sut.fetchUserInfo('expired', 'oidc-sub')).resolves.toBeUndefined();
    });

    it('should return nothing when the IdP rejects the token with a challenge', async () => {
      fetchMock.mockResolvedValue(
        new Response(null, { status: 401, headers: { 'www-authenticate': 'Bearer error="invalid_token"' } }),
      );

      await expect(sut.fetchUserInfo('expired', 'oidc-sub')).resolves.toBeUndefined();
    });

    it('should still fail when the IdP is down', async () => {
      fetchMock.mockResolvedValue(new Response('bad gateway', { status: 502 }));

      await expect(sut.fetchUserInfo('token', 'oidc-sub')).rejects.toBeInstanceOf(Error);
    });
  });
});
