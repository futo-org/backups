import { jest } from '@jest/globals';
import { NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { ApiKeyService } from './apiKey.service.js';

type Row = { id: string; name: string; keyHash: string; prefix: string; createdAt: Date; lastUsedAt: Date | null };

const makeService = () => {
  const rows: Row[] = [];
  const repository = {
    create: jest.fn((values: Pick<Row, 'name' | 'keyHash' | 'prefix'>) => {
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
  );

  return { service, rows };
};

describe(ApiKeyService.name, () => {
  it('returns the secret once and stores only its hash and a short prefix', async () => {
    const { service, rows } = makeService();

    const { key, secret } = await service.createApiKey({ name: 'provisioning script' });

    expect(secret).toMatch(/^fbk_[\w-]{43}$/);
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

  it('reports a missing key on revocation', async () => {
    const { service } = makeService();

    await expect(service.removeApiKey('missing')).rejects.toThrow(NotFoundException);
  });
});
