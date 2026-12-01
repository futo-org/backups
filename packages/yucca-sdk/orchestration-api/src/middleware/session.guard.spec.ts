import { jest } from '@jest/globals';
import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { createHash } from 'node:crypto';
import { ApiKeyService } from '../services/apiKey.service.js';
import { SessionService } from '../services/session.service.js';
import { SessionGuard, SessionOnly } from './session.guard.js';

const API_KEY = 'fbk_valid-key';

class HostController {
  handle() {}
}

@SessionOnly()
class KeyManagementController {
  handle() {}
}

const makeContext = (
  headers: Record<string, string> = {},
  controller: { prototype: { handle: () => void } } = HostController,
) =>
  ({
    getHandler: () => controller.prototype.handle,
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => ({ headers }) }),
  }) as unknown as ExecutionContext;

const context = makeContext();

const makeGuard = (moduleConfig: { requireSession?: boolean }) => {
  const config = { getSessionSecret: jest.fn().mockResolvedValue(Buffer.alloc(32, 1)) };
  const backend = {
    getBackend: jest.fn().mockResolvedValue({ configuration: { type: 'yucca', userId: 'user' } }),
  };
  const session = new SessionService(
    config as never,
    { get: () => moduleConfig } as never,
    backend as never,
    new JwtService(),
  );
  const apiKeyRepository = {
    getByHash: jest.fn((hash: string) =>
      Promise.resolve(
        hash === createHash('sha256').update(API_KEY).digest('hex') ? { id: 'key-1', lastUsedAt: null } : undefined,
      ),
    ),
    touch: jest.fn(() => Promise.resolve()),
  };
  const apiKeys = new ApiKeyService(
    { setContext: jest.fn(), warn: jest.fn() } as never,
    apiKeyRepository as never,
    { submitStructuredLog: jest.fn() } as never,
    { get: () => moduleConfig } as never,
  );

  return { guard: new SessionGuard(new Reflector(), session, apiKeys), backend, apiKeyRepository };
};

describe(SessionGuard.name, () => {
  it('lets the request through without reading the database when the host turns sessions off', async () => {
    const { guard, backend } = makeGuard({ requireSession: false });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(backend.getBackend).not.toHaveBeenCalled();
  });

  it('lets the request through without reading the database when the host does not set requireSession', async () => {
    const { guard, backend } = makeGuard({});

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(backend.getBackend).not.toHaveBeenCalled();
  });

  it('rejects a request without a session when the host requires one', async () => {
    const { guard } = makeGuard({ requireSession: true });

    await expect(guard.canActivate(context)).rejects.toThrow(UnauthorizedException);
  });

  describe('API keys', () => {
    it('accepts a valid key as a bearer token and records its use', async () => {
      const { guard, apiKeyRepository } = makeGuard({ requireSession: true });

      await expect(guard.canActivate(makeContext({ authorization: `Bearer ${API_KEY}` }))).resolves.toBe(true);
      expect(apiKeyRepository.touch).toHaveBeenCalledWith('key-1', expect.any(Date));
    });

    it('rejects an unknown key', async () => {
      const { guard } = makeGuard({ requireSession: true });

      await expect(guard.canActivate(makeContext({ authorization: 'Bearer fbk_unknown' }))).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('ignores bearer tokens that are not API keys', async () => {
      const { guard, apiKeyRepository } = makeGuard({ requireSession: true });

      await expect(guard.canActivate(makeContext({ authorization: 'Bearer something-else' }))).rejects.toThrow(
        UnauthorizedException,
      );
      expect(apiKeyRepository.getByHash).not.toHaveBeenCalled();
    });

    it('refuses a valid key on routes that manage API keys', async () => {
      const { guard } = makeGuard({ requireSession: true });

      await expect(
        guard.canActivate(makeContext({ authorization: `Bearer ${API_KEY}` }, KeyManagementController)),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
