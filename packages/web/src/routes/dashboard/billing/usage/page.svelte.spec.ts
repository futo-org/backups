import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { describe, expect, it } from 'vitest';
import UsagePage from './+page.svelte';

const periods = [
  {
    periodStart: '2026-12-02T12:00:00.000Z',
    periodEnd: '2027-01-02T12:00:00.000Z',
    usage: [{ day: '2026-12-03', megabyteMonths: 2048 }],
  },
  {
    periodStart: '2026-11-02T12:00:00.000Z',
    periodEnd: '2026-12-02T12:00:00.000Z',
    usage: [{ day: '2026-11-03', megabyteMonths: 512 }],
  },
];

const data = (overrides: Record<string, unknown> = {}) => ({
  user: null,
  showFamily: false,
  showBilling: true,
  periods,
  period: null,
  ...overrides,
});

describe('billing usage page', () => {
  it('starts with the newest period and shows an earlier one when chosen', async () => {
    await render(UsagePage, { data: data() });
    await expect.element(page.getByText('2.05 GB-months')).toBeInTheDocument();

    await page.getByRole('button', { name: 'Billing period (UTC)' }).click();
    await page.getByRole('option').nth(1).click();

    await expect.element(page.getByText('512 MB-months')).toBeInTheDocument();
    await expect
      .element(page.getByText('2.05 GB-months'))
      .not.toBeInTheDocument();
  });

  it('shows days and periods in UTC, and says so', async () => {
    await render(UsagePage, {
      data: data({
        periods: [
          {
            periodStart: '2026-07-01T00:30:00.000Z',
            periodEnd: '2026-08-01T00:30:00.000Z',
            usage: [{ day: '2026-07-01', megabyteMonths: 512 }],
          },
        ],
      }),
    });

    await expect.element(page.getByText('Day (UTC)')).toBeVisible();
    await expect
      .element(page.getByRole('cell', { name: '1 July 2026' }))
      .toBeVisible();
    await page.getByRole('button', { name: 'Billing period (UTC)' }).click();
    await expect
      .element(page.getByRole('option'))
      .toHaveTextContent('1 July 2026 to 1 August 2026');
  });

  it('opens the period a statement links to', async () => {
    await render(UsagePage, { data: data({ period: periods[1].periodStart }) });

    await expect.element(page.getByText('512 MB-months')).toBeInTheDocument();
  });

  it('says when there is no usage, and links back to Billing', async () => {
    await render(UsagePage, { data: data({ periods: [] }) });

    await expect
      .element(page.getByText('No usage recorded yet.'))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole('link', { name: 'Billing' }))
      .toHaveAttribute('href', '/dashboard/billing');
  });
});
