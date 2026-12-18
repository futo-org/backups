import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { describe, expect, it } from 'vitest';
import PublicPricing from './PublicPricing.svelte';

const pricing = {
  pricePerTerabyteMonth: '650',
  currency: 'usd',
  minimumMegabyteMonths: 500_000,
  minimumMegabyteMonthsCharge: 300,
  startsAt: null as string | null,
};

const daysFromNow = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString();

describe('public pricing', () => {
  it('shows the price, what is included and when billing starts', async () => {
    await render(PublicPricing, {
      pricing: { ...pricing, startsAt: daysFromNow(30) },
    });

    await expect
      .element(page.getByText(/\$3\.00 for 500 GB included/))
      .toBeVisible();
    await expect
      .element(page.getByText(/\$6\.50 per TB after that/))
      .toBeVisible();
    await expect.element(page.getByText(/Billing starts on/)).toBeVisible();
  });

  it('drops the billing start once billing has started', async () => {
    await render(PublicPricing, {
      pricing: { ...pricing, startsAt: daysFromNow(-30) },
    });

    await expect
      .element(page.getByText(/\$3\.00 for 500 GB included/))
      .toBeVisible();
    await expect
      .element(page.getByText(/Billing starts on/))
      .not.toBeInTheDocument();
  });

  it('says pricing is unavailable when the price cannot be read', async () => {
    await render(PublicPricing, {
      pricing: { ...pricing, pricePerTerabyteMonth: null, currency: null },
    });

    await expect
      .element(
        page.getByText('Pricing is not available right now', { exact: false }),
      )
      .toBeVisible();
  });

  it('labels the billing start as its UTC calendar date', async () => {
    const start = new Date(Date.now() + 30 * 86_400_000);
    start.setUTCHours(0, 0, 0, 0);
    await render(PublicPricing, {
      pricing: { ...pricing, startsAt: start.toISOString() },
    });

    const day = start.getUTCDate();
    const year = start.getUTCFullYear();
    await expect
      .element(
        page.getByText(
          new RegExp(
            String.raw`Billing starts on \D*${day}\D*${year}\D*\(UTC\)`,
          ),
        ),
      )
      .toBeVisible();
  });
});
