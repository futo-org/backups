import { getAuth, listConnections } from '@futo-org/backups-api-client';
import { futoBackupsGetFeatures, futoBackupsGetUsage } from '$lib/fetch-client';
import { configureYucca } from '$lib/providers';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@futo-org/backups-api-client', () => ({
  defaults: { baseUrl: '/api' },
  getAuth: vi.fn(),
  getRepositories: vi.fn(),
  listConnections: vi.fn(),
}));

vi.mock('$lib/fetch-client', () => ({
  defaults: { baseUrl: '/api' },
  futoBackupsGetFeatures: vi.fn(),
  futoBackupsGetRepositories: vi.fn(),
  futoBackupsGetUsage: vi.fn(),
}));

vi.mock('$lib/i18n', () => ({ setYuccaLanguage: vi.fn() }));

describe('getBillableBytes', () => {
  it('sums the billed bytes of every connection on the customer API', async () => {
    vi.mocked(listConnections).mockResolvedValue({
      connections: [{ billableBytes: 1024 }, { billableBytes: 2048 }],
    } as never);

    const provider = configureYucca({ api: 'customer', language: 'en' });

    await expect(provider.getBillableBytes()).resolves.toBe(3072);
  });

  it('reads the account usage from the orchestrator', async () => {
    vi.mocked(futoBackupsGetUsage).mockResolvedValue({ billableBytes: 4096 });

    const provider = configureYucca({ api: 'orchestrator', language: 'en' });

    await expect(provider.getBillableBytes()).resolves.toBe(4096);
  });
});

describe('getFeatures', () => {
  it('reads the feature flags of the signed-in user on the customer API', async () => {
    vi.mocked(getAuth).mockResolvedValue({
      features: { 'bit-units': true },
    } as never);

    const provider = configureYucca({ api: 'customer', language: 'en' });

    await expect(provider.getFeatures()).resolves.toEqual({
      'bit-units': true,
    });
  });

  it('reads the account feature flags from the orchestrator', async () => {
    vi.mocked(futoBackupsGetFeatures).mockResolvedValue({
      features: { 'bit-units': false },
    });

    const provider = configureYucca({ api: 'orchestrator', language: 'en' });

    await expect(provider.getFeatures()).resolves.toEqual({
      'bit-units': false,
    });
  });
});
