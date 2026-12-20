import { jest } from '@jest/globals';
import { BadRequestException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { ApiTokenScope } from 'src/enum.js';
import { ApiTokenCacheRepository } from 'src/repositories/apiTokenCache.repository.js';
import { ApiTokenService, MAX_API_TOKENS_PER_USER } from 'src/services/api/apiToken.service.js';
import { Mocks, newMocks } from '../../../test/mocks.js';

const auth = { id: 'user', sessionId: 'session', features: {} } as unknown as AuthDto;

const tokenRow = (
  overrides: Partial<{ expiresAt: Date | null; lastUsedAt: Date | null; lastUsedIp: string | null }>,
) => ({
  id: 'user',
  name: 'user',
  email: 'user@example.com',
  apiTokenId: 'token',
  scopes: [ApiTokenScope.RepositoriesRead],
  expiresAt: null,
  lastUsedAt: null,
  lastUsedIp: null,
  featureOverrides: [],
  testingGroups: [],
  ...overrides,
});

describe(ApiTokenService.name, () => {
  let mocks: Mocks;
  let sut: ApiTokenService;

  beforeEach(() => {
    mocks = newMocks();
    mocks.crypto.sha256Hex.mockImplementation((value) => `hash:${value}`);
    mocks.crypto.randomHex.mockReturnValue('ab'.repeat(32));
    mocks.apiToken.createWithinLimit.mockImplementation((token) => Promise.resolve({ id: 'token', ...token }) as never);
    sut = new ApiTokenService(mocks.apiToken as never, new ApiTokenCacheRepository(), mocks.crypto, mocks.wideContext);
  });

  describe('create', () => {
    it('stores only the hash and a display prefix of the secret', async () => {
      const { secret } = await sut.create(auth, {
        name: 'grafana',
        scopes: [ApiTokenScope.BillingRead, ApiTokenScope.RepositoriesRead, ApiTokenScope.BillingRead],
        expiresAt: null,
      });

      expect(secret).toBe(`fbt_${'ab'.repeat(32)}`);
      expect(mocks.apiToken.createWithinLimit).toHaveBeenCalledWith(
        {
          userId: 'user',
          name: 'grafana',
          tokenHash: `hash:${secret}`,
          prefix: 'fbt_abababab',
          scopes: [ApiTokenScope.RepositoriesRead, ApiTokenScope.BillingRead],
          expiresAt: null,
        },
        MAX_API_TOKENS_PER_USER,
      );
    });

    it('refuses an expiration date in the past', async () => {
      await expect(
        sut.create(auth, { name: 'old', scopes: [ApiTokenScope.AccountRead], expiresAt: new Date(Date.now() - 1000) }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.apiToken.createWithinLimit).not.toHaveBeenCalled();
    });

    it('refuses once the account has the maximum number of tokens', async () => {
      mocks.apiToken.createWithinLimit.mockResolvedValue(undefined);

      await expect(
        sut.create(auth, { name: 'one more', scopes: [ApiTokenScope.AccountRead], expiresAt: null }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('authenticate', () => {
    it('returns a scoped identity without a session', async () => {
      mocks.apiToken.getByHash.mockResolvedValue(tokenRow({}));

      await expect(sut.authenticate('fbt_secret', null)).resolves.toEqual(
        expect.objectContaining({
          id: 'user',
          sessionId: null,
          apiTokenId: 'token',
          connectionId: null,
          scopes: [ApiTokenScope.RepositoriesRead],
        }),
      );
      expect(mocks.apiToken.getByHash).toHaveBeenCalledWith('hash:fbt_secret');
    });

    it('refuses a cached token once it expires', async () => {
      mocks.apiToken.getByHash.mockResolvedValue(tokenRow({ expiresAt: new Date(Date.now() + 60_000) }));
      await sut.authenticate('fbt_secret', null);

      const later = Date.now() + 120_000;
      jest.spyOn(Date, 'now').mockReturnValue(later);
      try {
        await expect(sut.authenticate('fbt_secret', null)).rejects.toThrow('API token has expired');
      } finally {
        jest.restoreAllMocks();
      }
      expect(mocks.apiToken.getByHash).toHaveBeenCalledTimes(1);
    });

    it('serves repeat lookups from the cache', async () => {
      mocks.apiToken.getByHash.mockResolvedValue(tokenRow({}));

      await sut.authenticate('fbt_secret', null);
      await sut.authenticate('fbt_secret', null);

      expect(mocks.apiToken.getByHash).toHaveBeenCalledTimes(1);
    });

    it('rejects an unknown token', async () => {
      await expect(sut.authenticate('fbt_unknown', null)).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('rejects an expired token', async () => {
      mocks.apiToken.getByHash.mockResolvedValue(tokenRow({ expiresAt: new Date(Date.now() - 1000) }));

      await expect(sut.authenticate('fbt_secret', null)).rejects.toThrow('API token has expired');
    });

    it('records use at most every few minutes from the same address', async () => {
      mocks.apiToken.getByHash.mockResolvedValue(tokenRow({}));

      await sut.authenticate('fbt_secret', '203.0.113.7');
      await sut.authenticate('fbt_secret', '203.0.113.7');
      await sut.authenticate('fbt_secret', '198.51.100.2');

      expect(mocks.apiToken.touch).toHaveBeenCalledTimes(2);
      expect(mocks.apiToken.touch).toHaveBeenNthCalledWith(1, 'token', '203.0.113.7');
      expect(mocks.apiToken.touch).toHaveBeenNthCalledWith(2, 'token', '198.51.100.2');
    });
  });

  describe('update', () => {
    it('renames a token the user owns', async () => {
      mocks.apiToken.renameOwned.mockResolvedValue({ id: 'token', name: 'renamed', scopes: [] } as never);

      await expect(sut.update(auth, 'token', { name: 'renamed' })).resolves.toEqual(
        expect.objectContaining({ name: 'renamed' }),
      );
      expect(mocks.apiToken.renameOwned).toHaveBeenCalledWith('user', 'token', 'renamed');
    });

    it("404s a token the user doesn't own", async () => {
      await expect(sut.update(auth, 'other', { name: 'renamed' })).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('rotate', () => {
    it('issues a new secret and evicts the old one from the cache', async () => {
      mocks.apiToken.getByHash.mockResolvedValueOnce(tokenRow({}));
      await sut.authenticate('fbt_old', null);

      mocks.crypto.randomHex.mockReturnValue('cd'.repeat(32));
      mocks.apiToken.rotateOwned.mockImplementation(
        (_userId, id, secret) =>
          Promise.resolve({ token: { id, scopes: [], ...secret }, previousTokenHash: 'hash:fbt_old' }) as never,
      );
      const expiresAt = new Date(Date.now() + 86_400_000);

      const { secret } = await sut.rotate(auth, 'token', { expiresAt });

      expect(secret).toBe(`fbt_${'cd'.repeat(32)}`);
      expect(mocks.apiToken.rotateOwned).toHaveBeenCalledWith('user', 'token', {
        tokenHash: `hash:${secret}`,
        prefix: 'fbt_cdcdcdcd',
        expiresAt,
      });
      await expect(sut.authenticate('fbt_old', null)).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('refuses an expiration date in the past', async () => {
      await expect(sut.rotate(auth, 'token', { expiresAt: new Date(Date.now() - 1000) })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.apiToken.rotateOwned).not.toHaveBeenCalled();
    });

    it("404s a token the user doesn't own", async () => {
      await expect(sut.rotate(auth, 'other', { expiresAt: null })).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('revoke', () => {
    it('evicts the cached token so it stops working at once', async () => {
      mocks.apiToken.getByHash.mockResolvedValueOnce(tokenRow({}));
      await sut.authenticate('fbt_secret', null);

      mocks.apiToken.deleteOwned.mockResolvedValue('hash:fbt_secret');
      await sut.revoke(auth, 'token');

      await expect(sut.authenticate('fbt_secret', null)).rejects.toBeInstanceOf(UnauthorizedException);
      expect(mocks.apiToken.deleteOwned).toHaveBeenCalledWith('user', 'token');
    });

    it("404s a token the user doesn't own", async () => {
      await expect(sut.revoke(auth, 'other')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
