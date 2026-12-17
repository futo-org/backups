import {
  futoBackupsCreateSession,
  futoBackupsGetFeatures,
} from '$lib/fetch-client';
import { configureYucca } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import { resetFeatures } from '$lib/services/feature.service.svelte';
import FeatureFlagHarness from '../../../test-mocks/FeatureFlagHarness.svelte';
import { beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

vi.mock('$lib/fetch-client', { spy: true });

const unauthorized = () =>
  Object.assign(new Error('Error: 401'), { status: 401 });

const bitUnits = (enabled: boolean) => ({
  features: { 'bit-units': enabled },
});

beforeEach(() => {
  vi.clearAllMocks();
  queryClient.clear();
  resetFeatures();
  configureYucca({ api: 'orchestrator', language: 'en' });
  vi.mocked(futoBackupsCreateSession).mockResolvedValue(undefined as never);
});

it('shows bits after logging in to an account with bit units, without remounting', async () => {
  vi.mocked(futoBackupsGetFeatures)
    .mockRejectedValueOnce(unauthorized())
    .mockResolvedValue(bitUnits(true));

  await render(FeatureFlagHarness);
  await expect.element(page.getByText('1 MB')).toBeVisible();

  await page.getByRole('button', { name: 'Log in' }).click();

  await expect.element(page.getByText('Logged in')).toBeVisible();
  await expect.element(page.getByText('8 Mbit')).toBeVisible();
});

it('shows bits after linking an account with bit units, without remounting', async () => {
  vi.mocked(futoBackupsGetFeatures)
    .mockResolvedValueOnce({ features: {} })
    .mockResolvedValue(bitUnits(true));

  await render(FeatureFlagHarness);
  await expect.element(page.getByText('1 MB')).toBeVisible();

  await page.getByRole('button', { name: 'Link account' }).click();

  await expect.element(page.getByText('8 Mbit')).toBeVisible();
});

it('keeps the login and the current units when the flags cannot be reloaded', async () => {
  vi.mocked(futoBackupsGetFeatures)
    .mockResolvedValueOnce(bitUnits(true))
    .mockRejectedValue(new Error('Error: 503'));

  await render(FeatureFlagHarness);
  await expect.element(page.getByText('8 Mbit')).toBeVisible();

  await page.getByRole('button', { name: 'Log in' }).click();

  await expect.element(page.getByText('Logged in')).toBeVisible();
  await expect.element(page.getByText('8 Mbit')).toBeVisible();
  expect(futoBackupsGetFeatures).toHaveBeenCalledTimes(2);
});
