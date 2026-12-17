import {
  futoBackupsGetBilling,
  futoBackupsGetFeatures,
} from '$lib/fetch-client';
import { configureYucca, type YuccaBilling } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import { setLocale } from '@immich/ui';
import { beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import DashboardCurrentUsage from './DashboardCurrentUsage.svelte';

vi.mock('$lib/fetch-client', { spy: true });

const show = async (billing: YuccaBilling | null) => {
  if (billing) {
    vi.mocked(futoBackupsGetBilling).mockResolvedValue({
      enabled: true,
      ...billing,
    } as never);
  } else {
    vi.mocked(futoBackupsGetBilling).mockRejectedValue({ status: 404 });
  }

  await render(DashboardCurrentUsage);
};

beforeEach(() => {
  vi.clearAllMocks();
  setLocale('en-US');
  queryClient.clear();
  configureYucca({ api: 'orchestrator', language: 'en' });
  vi.mocked(futoBackupsGetFeatures).mockResolvedValue({
    features: { billing: true },
  });
});

it('shows the date billing starts while usage is not charged yet', async () => {
  await show({
    startsAt: '2027-01-01T00:00:00.000Z',
    started: false,
    estimate: null,
  });

  await expect
    .element(page.getByText('Free until January 1, 2027'))
    .toBeVisible();
});

it('shows the storage as free without a billing start date', async () => {
  await show({ startsAt: null, started: false, estimate: null });

  await expect.element(page.getByText('Free', { exact: true })).toBeVisible();
});

it('shows the estimate of the current period once billing has started', async () => {
  await show({
    startsAt: '2026-01-01T00:00:00.000Z',
    started: true,
    estimate: { amount: 320, currency: 'eur' },
  });

  await expect.element(page.getByText('€3.20')).toBeVisible();
  await expect.element(page.getByText(/Free/)).not.toBeInTheDocument();
});

it('claims nothing without a FUTO Backups account', async () => {
  await show(null);

  await expect.element(page.getByText('—')).toBeVisible();
  await expect.element(page.getByText(/Free/)).not.toBeInTheDocument();
});

it('shows the storage as free when billing is not enabled for the account', async () => {
  vi.mocked(futoBackupsGetFeatures).mockResolvedValue({ features: {} });

  await show({
    startsAt: '2026-01-01T00:00:00.000Z',
    started: true,
    estimate: null,
  });

  await expect.element(page.getByText('Free', { exact: true })).toBeVisible();
});
