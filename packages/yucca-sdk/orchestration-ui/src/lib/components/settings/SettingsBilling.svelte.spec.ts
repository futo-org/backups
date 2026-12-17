import {
  futoBackupsGetBackends,
  futoBackupsGetBilling,
  futoBackupsGetUsage,
  type BillingDto,
} from '$lib/fetch-client';
import { configureYucca } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import { setLocale } from '@immich/ui';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import SettingsBilling from './SettingsBilling.svelte';

vi.mock('$lib/fetch-client', { spy: true });

const webUrl = 'https://backups.test';

const billing = (overrides: Partial<BillingDto> = {}): BillingDto => ({
  enabled: true,
  required: true,
  startsAt: null,
  started: false,
  gracePeriodDays: 7,
  retentionDays: 30,
  status: 'active',
  route: 'self_managed',
  currentPeriodStart: '2026-12-01T00:00:00.000Z',
  currentPeriodEnd: '2027-01-01T00:00:00.000Z',
  cancelAt: null,
  inactiveReason: null,
  paymentFailedAt: null,
  estimate: {
    megabyteMonths: 102_400,
    carriedOverMegabyteMonths: 0,
    amount: 450,
    currency: 'usd',
  },
  statements: [],
  activeBackups: 1,
  payer: null,
  coveredUntil: null,
  ...overrides,
});

const open = async (response: BillingDto) => {
  vi.mocked(futoBackupsGetBilling).mockResolvedValue(response);
  await render(SettingsBilling);
  await page.getByRole('button', { name: /^Billing/ }).click();
};

const link = (name: string) => page.getByRole('link', { name, exact: true });

beforeEach(() => {
  vi.clearAllMocks();
  setLocale('en-GB');
  queryClient.clear();
  configureYucca({ api: 'orchestrator', language: 'en' });
  vi.mocked(futoBackupsGetBackends).mockResolvedValue({
    backends: [
      {
        id: 'cloud',
        type: 'yucca',
        description: 'FUTO Backups',
        isOnline: true,
        webUrl,
      },
    ],
  });
  vi.mocked(futoBackupsGetUsage).mockResolvedValue({
    billableBytes: 100 * 1024 ** 3,
  });
});

describe('without a subscription', () => {
  it('sends the user to the web app to subscribe', async () => {
    await open(
      billing({
        status: null,
        currentPeriodStart: null,
        currentPeriodEnd: null,
        estimate: null,
        activeBackups: 0,
      }),
    );

    await expect
      .element(link('Subscribe'))
      .toHaveAttribute('href', `${webUrl}/dashboard/billing`);
    await expect.element(link('Subscribe')).toHaveAttribute('target', '_blank');
  });

  it('warns that unpaid backups are at risk', async () => {
    await open(
      billing({
        status: null,
        currentPeriodStart: null,
        currentPeriodEnd: null,
        estimate: null,
        activeBackups: 2,
      }),
    );

    await expect
      .element(page.getByText('Your 2 backups are at risk'))
      .toBeVisible();
  });
});

describe('with an active subscription', () => {
  it('shows the storage used, the estimate and the next billing date in UTC', async () => {
    await open(billing());

    await expect
      .element(page.getByRole('textbox', { name: 'Storage Used' }))
      .toHaveValue('100 GiB');
    await expect
      .element(page.getByRole('textbox', { name: 'Estimated so far' }))
      .toHaveValue('US$4.50');
    await expect.element(page.getByText('102.4 GB-months')).toBeVisible();
    await expect
      .element(page.getByRole('textbox', { name: 'Next Billing Date' }))
      .toHaveValue('1 January 2027 (UTC)');
    await expect
      .element(link('Manage billing'))
      .toHaveAttribute('href', `${webUrl}/dashboard/billing`);
  });
});

describe('with a cancellation scheduled', () => {
  it('says when the subscription ends and stops showing the next billing date', async () => {
    await open(billing({ cancelAt: '2027-01-01T00:00:00.000Z' }));

    await expect
      .element(
        page.getByText('Your subscription ends on 1 January 2027 (UTC).'),
      )
      .toBeVisible();
    await expect
      .element(page.getByRole('textbox', { name: 'Next Billing Date' }))
      .not.toBeInTheDocument();
    await expect
      .element(link('Manage billing'))
      .toHaveAttribute('href', `${webUrl}/dashboard/billing`);
  });
});

describe('with a failing payment', () => {
  it('asks the user to fix payment details on the web app', async () => {
    await open(billing({ paymentFailedAt: '2026-12-10T00:00:00.000Z' }));

    await expect
      .element(
        page.getByText(
          'Your last payment failed. We pause backups 7 days after a failed payment.',
          { exact: false },
        ),
      )
      .toBeVisible();
    await expect
      .element(link('Fix payment details'))
      .toHaveAttribute('href', `${webUrl}/dashboard/billing`);
  });

  it('says backups are paused once the subscription has lapsed', async () => {
    await open(
      billing({ status: 'inactive', inactiveReason: 'payment_failed' }),
    );

    await expect
      .element(
        page.getByText(
          'A payment failed, so we paused your backups and restores.',
          { exact: false },
        ),
      )
      .toBeVisible();
  });
});

describe('as a family member', () => {
  it('names the owner who pays and links to the family page', async () => {
    await open(
      billing({
        status: null,
        estimate: null,
        currentPeriodStart: null,
        currentPeriodEnd: null,
        activeBackups: 0,
        payer: { name: 'Sam', backupsAllowed: true },
      }),
    );

    await expect
      .element(page.getByText('Sam pays for your storage.', { exact: false }))
      .toBeVisible();
    await expect
      .element(link('Go to Family'))
      .toHaveAttribute('href', `${webUrl}/dashboard/family`);
    await expect.element(link('Subscribe')).not.toBeInTheDocument();
  });
});

it('shows billing as free during the beta, with no actions', async () => {
  await open(billing({ enabled: false, status: null, estimate: null }));

  await expect
    .element(page.getByText('FUTO Backups is free during the beta.'))
    .toBeVisible();
  await expect
    .element(page.getByRole('textbox', { name: 'Storage Used' }))
    .toHaveValue('100 GiB');
  await expect.element(link('Subscribe')).not.toBeInTheDocument();
  await expect.element(link('Manage billing')).not.toBeInTheDocument();
});

it('leaves billing out when no FUTO Backups account is connected', async () => {
  vi.mocked(futoBackupsGetBilling).mockRejectedValue(
    Object.assign(new Error('Not Found'), { status: 404 }),
  );
  await render(SettingsBilling);

  await vi.waitFor(() => expect(futoBackupsGetBilling).toHaveBeenCalled());
  await expect
    .element(page.getByRole('button', { name: /^Billing/ }))
    .not.toBeInTheDocument();
});
