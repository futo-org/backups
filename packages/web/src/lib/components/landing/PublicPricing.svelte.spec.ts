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
  it('shows the monthly price, what is included and the extra TB price', async () => {
    await render(PublicPricing, { pricing });

    await expect.element(page.getByText(/\$3\s*a month/)).toBeVisible();
    await expect.element(page.getByText('Storage included')).toBeVisible();
    await expect.element(page.getByText(/^500 GB$/).first()).toBeVisible();
    await expect.element(page.getByText(/\$6\.50$/)).toBeVisible();
  });

  it('estimates 1 TB first and updates when a preset is picked', async () => {
    await render(PublicPricing, { pricing });

    await expect.element(page.getByText(/\$6\.25\s*a month/)).toBeVisible();

    await page.getByRole('button', { name: /^5 TB$/ }).click();

    await expect
      .element(page.getByRole('button', { name: /^5 TB$/ }))
      .toHaveAttribute('aria-pressed', 'true');
    await expect.element(page.getByText(/\$32\.25\s*a month/)).toBeVisible();
  });

  it('says when billing starts, as its UTC date', async () => {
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
            String.raw`We start to charge on \D*${day}\D*${year}\D*\(UTC\)`,
          ),
        ),
      )
      .toBeVisible();
  });

  it('drops the billing start once billing has started', async () => {
    await render(PublicPricing, {
      pricing: { ...pricing, startsAt: daysFromNow(-30) },
    });

    await expect.element(page.getByText(/\$3\s*a month/)).toBeVisible();
    await expect
      .element(page.getByText(/We start to charge/))
      .not.toBeInTheDocument();
  });

  it('says prices are unavailable when the price cannot be read', async () => {
    await render(PublicPricing, {
      pricing: { ...pricing, pricePerTerabyteMonth: null, currency: null },
    });

    await expect
      .element(page.getByText(/We cannot show prices right now/))
      .toBeVisible();
  });
  it('charges the included storage at the TB price when there is no fixed charge', async () => {
    await render(PublicPricing, {
      pricing: { ...pricing, minimumMegabyteMonthsCharge: null },
    });

    await expect
      .element(page.getByText(/\$3\.25\s*a month/).first())
      .toBeVisible();

    await page.getByRole('button', { name: /^500 GB$/ }).click();

    await expect.element(page.getByText(/\$3\.25\s*a month/)).toHaveLength(2);
  });

  it('shows the TB price when nothing is included', async () => {
    await render(PublicPricing, {
      pricing: {
        ...pricing,
        minimumMegabyteMonths: 0,
        minimumMegabyteMonthsCharge: null,
      },
    });

    await expect
      .element(page.getByText(/\$6\.50\s*per TB a month/))
      .toBeVisible();
    await expect
      .element(page.getByText('Storage included'))
      .not.toBeInTheDocument();
  });
});
