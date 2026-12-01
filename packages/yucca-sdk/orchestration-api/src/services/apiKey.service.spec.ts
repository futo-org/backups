import { jest } from '@jest/globals';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { ApiKeyService } from './apiKey.service.js';

type Row = {
  id: string;
  name: string;
  userId: string;
  keyHash: string;
  prefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
};

const makeService = ({ requireSession = true, connectedUserId = 'owner' as string | null } = {}) => {
  const rows: Row[] = [];
  const repository = {
    create: jest.fn((values: Pick<Row, 'name' | 'userId' | 'keyHash' | 'prefix'>) => {
      const row = { ...values, id: `key-${rows.length + 1}`, createdAt: new Date(), lastUsedAt: null };
      rows.push(row);
      return Promise.resolve(row);
    }),
    getAll: jest.fn(() => Promise.resolve([...rows])),
    remove: jest.fn((id: string) => Promise.resolve(rows.some((row) => row.id === id))),
  };

  const service = new ApiKeyService(
    { setContext: jest.fn(), warn: jest.fn() } as never,
    repository as never,
    { submitStructuredLog: jest.fn() } as never,
    { get: () => ({ requireSession }) } as never,
    { cloudConfiguration: () => Promise.resolve(connectedUserId ? { userId: connectedUserId } : undefined) } as never,
  );

  return { service, rows };
};

describe(ApiKeyService.name, () => {
  it('returns the secret once and stores only its hash and a short prefix', async () => {
    const { service, rows } = makeService();

    const { key, secret } = await service.createApiKey({ name: 'provisioning script' });

    expect(secret).toMatch(/^fbk_[\w-]{43}$/);
    expect(rows[0].userId).toBe('owner');
    expect(rows[0].keyHash).toBe(createHash('sha256').update(secret).digest('hex'));
    expect(key.prefix).toBe(secret.slice(0, 12));
    expect(JSON.stringify(rows)).not.toContain(secret);
  });

  it('lists keys without their secrets', async () => {
    const { service } = makeService();
    const { secret } = await service.createApiKey({ name: 'provisioning script' });

    const { keys } = await service.getApiKeys();

    expect(keys).toEqual([expect.objectContaining({ name: 'provisioning script' })]);
    expect(JSON.stringify(keys)).not.toContain(secret);
  });

  it('is not found where the host does not require sign-in, such as in Immich', async () => {
    const { service } = makeService({ requireSession: false });

    await expect(service.getApiKeys()).rejects.toThrow(NotFoundException);
    await expect(service.createApiKey({ name: 'provisioning script' })).rejects.toThrow(NotFoundException);
    await expect(service.removeApiKey('key-1')).rejects.toThrow(NotFoundException);
  });

  it('refuses to create a key before an account is connected', async () => {
    const { service, rows } = makeService({ connectedUserId: null });

    await expect(service.createApiKey({ name: 'provisioning script' })).rejects.toThrow(BadRequestException);
    expect(rows).toHaveLength(0);
  });

  it('reports a missing key on revocation', async () => {
    const { service } = makeService();

    await expect(service.removeApiKey('missing')).rejects.toThrow(NotFoundException);
  });
});
