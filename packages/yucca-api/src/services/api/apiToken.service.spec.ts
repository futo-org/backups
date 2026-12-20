import { BadRequestException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { ApiTokenScope } from 'src/enum.js';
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
    mocks.apiToken.create.mockImplementation((token) => Promise.resolve({ id: 'token', ...token }) as never);
    sut = new ApiTokenService(mocks.apiToken as never, mocks.crypto, mocks.wideContext);
  });

  describe('create', () => {
    it('stores only the hash and a display prefix of the secret', async () => {
      mocks.apiToken.countByUser.mockResolvedValue(0);

      const { secret } = await sut.create(auth, {
        name: 'grafana',
        scopes: [ApiTokenScope.BillingRead, ApiTokenScope.RepositoriesRead, ApiTokenScope.BillingRead],
        expiresAt: null,
      });

      expect(secret).toBe(`fbt_${'ab'.repeat(32)}`);
      expect(mocks.apiToken.create).toHaveBeenCalledWith({
        userId: 'user',
        name: 'grafana',
        tokenHash: `hash:${secret}`,
        prefix: 'fbt_abababab',
        scopes: [ApiTokenScope.RepositoriesRead, ApiTokenScope.BillingRead],
        expiresAt: null,
      });
    });

    it('refuses an expiration date in the past', async () => {
      await expect(
        sut.create(auth, { name: 'old', scopes: [ApiTokenScope.AccountRead], expiresAt: new Date(Date.now() - 1000) }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.apiToken.create).not.toHaveBeenCalled();
    });

    it('refuses once the account has the maximum number of tokens', async () => {
      mocks.apiToken.countByUser.mockResolvedValue(MAX_API_TOKENS_PER_USER);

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
