import {
  getAuth,
  getBilling,
  listConnections,
} from '@futo-org/backups-api-client';
import {
  futoBackupsGetBilling,
  futoBackupsGetFeatures,
  futoBackupsGetUsage,
} from '$lib/fetch-client';
import { configureYucca } from '$lib/providers';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@futo-org/backups-api-client', () => ({
  defaults: { baseUrl: '/api' },
  getAuth: vi.fn(),
  getBilling: vi.fn(),
  getRepositories: vi.fn(),
  listConnections: vi.fn(),
}));

vi.mock('$lib/fetch-client', () => ({
  defaults: { baseUrl: '/api' },
  futoBackupsGetBilling: vi.fn(),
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

describe('getBilling', () => {
  it('reads when the signed-in user starts being charged on the customer API', async () => {
    vi.mocked(getBilling).mockResolvedValue({
      enabled: true,
      startsAt: '2027-01-01T00:00:00.000Z',
      started: false,
      estimate: {
        megabyteMonths: 10,
        carriedOverMegabyteMonths: 0,
        amount: 320,
        currency: 'eur',
      },
    } as never);

    const provider = configureYucca({ api: 'customer', language: 'en' });

    await expect(provider.getBilling()).resolves.toEqual({
      startsAt: '2027-01-01T00:00:00.000Z',
      started: false,
      estimate: { amount: 320, currency: 'eur' },
    });
  });

  it('reports nothing charged when the deployment takes no payments', async () => {
    vi.mocked(getBilling).mockResolvedValue({
      enabled: false,
      startsAt: '2026-01-01T00:00:00.000Z',
      started: true,
      estimate: null,
    } as never);

    const provider = configureYucca({ api: 'customer', language: 'en' });

    await expect(provider.getBilling()).resolves.toEqual({
      startsAt: null,
      started: false,
      estimate: null,
    });
  });

  it('reads the account billing from the orchestrator the same way', async () => {
    vi.mocked(futoBackupsGetBilling).mockResolvedValue({
      enabled: true,
      startsAt: '2027-01-01T00:00:00.000Z',
      started: true,
      estimate: {
        megabyteMonths: 10,
        carriedOverMegabyteMonths: 0,
        amount: 320,
        currency: 'eur',
      },
    } as never);

    const provider = configureYucca({ api: 'orchestrator', language: 'en' });

    await expect(provider.getBilling()).resolves.toEqual({
      startsAt: '2027-01-01T00:00:00.000Z',
      started: true,
      estimate: { amount: 320, currency: 'eur' },
    });
  });
});
