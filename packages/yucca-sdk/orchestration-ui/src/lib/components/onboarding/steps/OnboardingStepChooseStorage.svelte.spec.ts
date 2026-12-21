import {
  futoBackupsGetBillingPricing,
  type BillingPricingDto,
} from '$lib/fetch-client';
import { configureYucca } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import { billingKeys } from '$lib/services/billing.service';
import { setLocale } from '@immich/ui';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import OnboardingStepChooseStorage from './OnboardingStepChooseStorage.svelte';

vi.mock('$lib/fetch-client', { spy: true });

const pricing: BillingPricingDto = {
  pricePerTerabyteMonth: '650',
  currency: 'usd',
  minimumMegabyteMonths: 0,
  minimumMegabyteMonthsCharge: null,
  startsAt: null,
  webUrl: 'https://backups.futo.cloud',
};

const show = async (overrides: Partial<BillingPricingDto> = {}) => {
  vi.mocked(futoBackupsGetBillingPricing).mockResolvedValue({
    ...pricing,
    ...overrides,
  });
  await render(OnboardingStepChooseStorage, { onConfirm: () => {} });
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  setLocale('en-US');
  queryClient.clear();
  configureYucca({ api: 'orchestrator', language: 'en' });
});

it('shows the FUTO Cloud price per TB', async () => {
  await show();

  await expect.element(page.getByText('$6.50 per TB a month')).toBeVisible();
  await expect.element(page.getByText(/Free until/)).not.toBeInTheDocument();
});

it('shows the monthly minimum and the storage it includes', async () => {
  await show({
    minimumMegabyteMonths: 500_000,
    minimumMegabyteMonthsCharge: 300,
  });

  await expect.element(page.getByText('$6.50 per TB a month')).toBeVisible();
  await expect
    .element(page.getByText('Minimum $3.00/month with 500 GB included'))
    .toBeVisible();
});

it('shows FUTO Cloud as free until billing starts', async () => {
  vi.useFakeTimers({
    now: new Date('2026-12-21T00:00:00.000Z'),
    toFake: ['Date'],
  });

  await show({ startsAt: '2027-01-15T00:00:00.000Z' });

  await expect
    .element(page.getByText('Free until January 15, 2027'))
    .toBeVisible();
});

it('shows S3 storage and Buddy Backups as always free', async () => {
  await show();

  await expect.element(page.getByText('Always free').nth(0)).toBeVisible();
  await expect.element(page.getByText('Always free').nth(1)).toBeVisible();
  await expect
    .element(page.getByText('You only pay your storage provider.'))
    .toBeVisible();
});

it('links to the pricing on the FUTO Backups web app', async () => {
  await show();

  await expect
    .element(
      page.getByRole('link', {
        name: 'See FUTO Cloud pricing on backups.futo.cloud',
      }),
    )
    .toHaveAttribute('href', 'https://backups.futo.cloud/pricing');
});

it('keeps S3 storage free when the FUTO Cloud price cannot be read', async () => {
  queryClient.setQueryDefaults(billingKeys.pricing, { retry: false });
  onTestFinished(() => queryClient.setQueryDefaults(billingKeys.pricing, {}));
  vi.mocked(futoBackupsGetBillingPricing).mockRejectedValue(
    new Error('offline'),
  );
  await render(OnboardingStepChooseStorage, { onConfirm: () => {} });

  expect(futoBackupsGetBillingPricing).toHaveBeenCalled();
  await expect
    .poll(() => queryClient.getQueryState(billingKeys.pricing)?.status)
    .toBe('error');
  await expect
    .element(page.getByText('You only pay your storage provider.'))
    .toBeVisible();
  await expect.element(page.getByText(/per TB/)).not.toBeInTheDocument();
});
