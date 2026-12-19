import { BILLING_POLL_INTERVAL_MS } from '$lib/constants';
import {
  futoBackupsCreateSubscription,
  futoBackupsGetBackends,
  futoBackupsGetBilling,
  futoBackupsGetBillingCountries,
  futoBackupsGetUsage,
  futoBackupsStartCheckout,
  futoBackupsStartPaymentMethod,
  type BillingDto,
} from '$lib/fetch-client';
import { SocketEvent } from '$lib/events';
import { configureYucca } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import { useBackendEventHandler } from '$lib/services/backend.service';
import { setLocale } from '@immich/ui';
import { loadStripe } from '@stripe/stripe-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import SettingsBilling from './SettingsBilling.svelte';

vi.mock('$lib/fetch-client', { spy: true });
vi.mock('@stripe/stripe-js', () => ({ loadStripe: vi.fn() }));

const webUrl = 'https://backups.test';
const ipConfirmationUrl =
  'https://backups.test/api/billing/ip-confirmation?token=test';

const cardForm = (confirmationUrl: string | null = ipConfirmationUrl) => ({
  publishableKey: 'pk_test',
  customerSessionClientSecret: 'cuss_test',
  ipConfirmationUrl: confirmationUrl,
});

const startCardCheckout = (confirmationUrl?: string | null) =>
  vi.mocked(futoBackupsStartCheckout).mockResolvedValue({
    url: null,
    payment: cardForm(confirmationUrl),
  });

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
  currency: null,
  minimumCharge: null,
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
  entitlement: null,
  ...overrides,
});

const open = async (response: BillingDto) => {
  vi.mocked(futoBackupsGetBilling).mockResolvedValue(response);
  await render(SettingsBilling);
  await page.getByRole('button', { name: /^Billing/ }).click();
};

const link = (name: string) => page.getByRole('link', { name, exact: true });

const unsubscribed = (overrides: Partial<BillingDto> = {}) =>
  billing({
    status: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    estimate: null,
    activeBackups: 0,
    ...overrides,
  });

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
    billableBytes: 100 * 1000 ** 3,
  });
  vi.mocked(futoBackupsGetBillingCountries).mockResolvedValue({
    countries: [
      { code: 'GB', supported: true, route: 'self_managed' },
      { code: 'US', supported: true, route: 'provider_merchant' },
    ],
  });
  vi.mocked(loadStripe).mockResolvedValue(null);
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
  vi.spyOn(Navigator.prototype, 'languages', 'get').mockReturnValue(['en-GB']);
});

describe('without a subscription', () => {
  it('starts a checkout from the billing country', async () => {
    startCardCheckout();
    await open(unsubscribed());

    await page.getByRole('button', { name: 'Continue to payment' }).click();

    await vi.waitFor(() =>
      expect(futoBackupsStartCheckout).toHaveBeenCalledWith({ country: 'GB' }),
    );
    await vi.waitFor(() => expect(loadStripe).toHaveBeenCalledWith('pk_test'));
  });

  it("sends the browser's IP to FUTO Backups as tax evidence when the card form opens", async () => {
    startCardCheckout();
    await open(unsubscribed());

    await page.getByRole('button', { name: 'Continue to payment' }).click();

    await vi.waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(ipConfirmationUrl, { method: 'POST' }),
    );
  });

  it('checks again after a card payment until Stripe confirms, and only then says the user is subscribed', async () => {
    vi.mocked(loadStripe).mockResolvedValue({
      elements: () => ({
        create: () => ({
          mount: (node: HTMLElement) => node.append('Card fields'),
          on: vi.fn(),
          destroy: vi.fn(),
        }),
        submit: () => Promise.resolve({}),
      }),
      createConfirmationToken: () =>
        Promise.resolve({ confirmationToken: { id: 'ctoken_1' } }),
    } as never);
    startCardCheckout(null);
    vi.mocked(futoBackupsCreateSubscription).mockResolvedValue({
      status: 'active',
      subscription: 'sub_1',
      clientSecret: null,
    });
    await open(unsubscribed({ activeBackups: 2 }));
    await page.getByRole('button', { name: 'Continue to payment' }).click();
    await expect.element(page.getByText('Card fields')).toBeVisible();
    vi.useFakeTimers({ toFake: ['setInterval'] });

    try {
      await page.getByRole('button', { name: 'Subscribe' }).click();

      await expect
        .element(page.getByText(/Stripe is confirming your payment/))
        .toBeVisible();
      await expect
        .element(page.getByText("You're subscribed"))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByText('Your 2 backups are at risk'))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByRole('button', { name: 'Continue to payment' }))
        .not.toBeInTheDocument();

      vi.mocked(futoBackupsGetBilling).mockResolvedValue(billing());
      await vi.advanceTimersByTimeAsync(BILLING_POLL_INTERVAL_MS);

      await expect.element(page.getByText("You're subscribed")).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers the FUTO Backups website when the payment form cannot load', async () => {
    startCardCheckout();
    await open(unsubscribed());

    await page.getByRole('button', { name: 'Continue to payment' }).click();

    await expect
      .element(
        page.getByText('You can finish paying on the FUTO Backups website.'),
      )
      .toBeVisible();
    await expect
      .element(link('Continue'))
      .toHaveAttribute('href', `${webUrl}/dashboard/billing`);
  });

  it.each([
    [
      'cannot be reached',
      () => Promise.reject(new TypeError('Failed to fetch')),
    ],
    [
      'refuses the link',
      () => Promise.resolve(new Response(null, { status: 400 })),
    ],
  ])(
    'offers the FUTO Backups website when the IP confirmation %s',
    async (_, respond) => {
      vi.mocked(fetch).mockImplementation(respond);
      vi.mocked(loadStripe).mockReturnValue(new Promise(() => {}));
      startCardCheckout();
      await open(unsubscribed());

      await page.getByRole('button', { name: 'Continue to payment' }).click();

      await expect
        .element(link('Continue'))
        .toHaveAttribute('href', `${webUrl}/dashboard/billing`);
    },
  );

  it("opens Stripe's page in a new tab for countries paid there", async () => {
    const tab = { opener: globalThis } as unknown as Window;
    const opened = vi.spyOn(globalThis, 'open').mockReturnValue(tab);
    vi.mocked(futoBackupsStartCheckout).mockResolvedValue({
      url: 'https://checkout.stripe.test/session',
      payment: null,
    });
    await open(unsubscribed());

    await page.getByRole('button', { name: 'Continue to payment' }).click();

    await vi.waitFor(() =>
      expect(opened).toHaveBeenCalledWith(
        'https://checkout.stripe.test/session',
        '_blank',
      ),
    );
    expect(tab.opener).toBeNull();
  });

  it("offers a link to Stripe's page when the browser blocks the new tab", async () => {
    vi.spyOn(globalThis, 'open').mockReturnValue(null);
    vi.mocked(futoBackupsStartCheckout).mockResolvedValue({
      url: 'https://checkout.stripe.test/session',
      payment: null,
    });
    await open(unsubscribed());

    await page.getByRole('button', { name: 'Continue to payment' }).click();

    await expect
      .element(page.getByText('Your browser blocked the payment page.'))
      .toBeVisible();
    await expect
      .element(link('Continue'))
      .toHaveAttribute('href', 'https://checkout.stripe.test/session');
  });

  it('warns that unpaid backups are at risk', async () => {
    await open(unsubscribed({ activeBackups: 2 }));

    await expect
      .element(page.getByText('Your 2 backups are at risk'))
      .toBeVisible();
  });

  it('allows a finite grant without starting checkout or requesting a payment method', async () => {
    await open(
      unsubscribed({
        activeBackups: 2,
        entitlement: { endsAt: null, freeGigabytes: 100, overQuota: false },
      }),
    );
    await expect
      .element(page.getByText('You have 100 GB of free storage.'))
      .toBeVisible();
    await expect
      .element(page.getByText(/without a subscription or card/))
      .toBeVisible();
    await expect.element(page.getByText(/at risk/)).not.toBeInTheDocument();
    expect(futoBackupsStartCheckout).not.toHaveBeenCalled();
    expect(futoBackupsStartPaymentMethod).not.toHaveBeenCalled();
    expect(futoBackupsCreateSubscription).not.toHaveBeenCalled();
  });

  it('says the storage is free and does not put backups at risk', async () => {
    await open(
      unsubscribed({
        activeBackups: 2,
        entitlement: { endsAt: '2027-06-01T00:00:00.000Z' },
      }),
    );

    await expect
      .element(
        page.getByText('All of your storage is free until 1 June 2027 (UTC).'),
      )
      .toBeVisible();
    await expect
      .element(page.getByText('Your 2 backups are at risk'))
      .not.toBeInTheDocument();
  });
});

describe('with an active subscription', () => {
  it('shows the storage used, the estimate and the next billing date in UTC', async () => {
    await open(billing());

    await expect
      .element(page.getByRole('textbox', { name: 'Storage Used' }))
      .toHaveValue('100 GB');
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
  it('asks for a new card in place', async () => {
    vi.mocked(futoBackupsStartPaymentMethod).mockResolvedValue({
      url: null,
      form: { ...cardForm(), country: 'GB' },
    });
    await open(billing({ paymentFailedAt: '2026-12-10T00:00:00.000Z' }));

    await expect
      .element(
        page.getByText(
          'Your last payment failed. We pause backups 7 days after a failed payment.',
          { exact: false },
        ),
      )
      .toBeVisible();

    await page.getByRole('button', { name: 'Fix payment details' }).click();

    await vi.waitFor(() => expect(loadStripe).toHaveBeenCalledWith('pk_test'));
    await expect
      .element(page.getByRole('textbox', { name: 'Billing country' }))
      .toHaveValue('United Kingdom');
  });

  it("opens Stripe's page in a new tab when the card is changed there", async () => {
    const tab = { opener: globalThis } as unknown as Window;
    const opened = vi.spyOn(globalThis, 'open').mockReturnValue(tab);
    vi.mocked(futoBackupsStartPaymentMethod).mockResolvedValue({
      url: 'https://billing.stripe.test/session',
      form: null,
    });
    await open(billing({ paymentFailedAt: '2026-12-10T00:00:00.000Z' }));

    await page.getByRole('button', { name: 'Fix payment details' }).click();

    await vi.waitFor(() =>
      expect(opened).toHaveBeenCalledWith(
        'https://billing.stripe.test/session',
        '_blank',
      ),
    );
    expect(tab.opener).toBeNull();
  });

  it("offers a link to Stripe's card page when the browser blocks the new tab", async () => {
    vi.spyOn(globalThis, 'open').mockReturnValue(null);
    vi.mocked(futoBackupsStartPaymentMethod).mockResolvedValue({
      url: 'https://billing.stripe.test/session',
      form: null,
    });
    await open(billing({ paymentFailedAt: '2026-12-10T00:00:00.000Z' }));

    await page.getByRole('button', { name: 'Fix payment details' }).click();

    await expect
      .element(link('Continue'))
      .toHaveAttribute('href', 'https://billing.stripe.test/session');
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
    await expect
      .element(page.getByRole('button', { name: 'Continue to payment' }))
      .not.toBeInTheDocument();
  });
});

it('says the storage is not charged, with no actions', async () => {
  await open(billing({ enabled: false, status: null, estimate: null }));

  await expect
    .element(page.getByText("Your storage isn't charged."))
    .toBeVisible();
  await expect
    .element(page.getByRole('textbox', { name: 'Storage Used' }))
    .toHaveValue('100 GB');
  await expect
    .element(page.getByRole('button', { name: 'Continue to payment' }))
    .not.toBeInTheDocument();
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

it('shows billing once an account is linked, without reopening settings', async () => {
  vi.mocked(futoBackupsGetBilling).mockRejectedValue(
    Object.assign(new Error('Not Found'), { status: 404 }),
  );
  await render(SettingsBilling);
  await vi.waitFor(() => expect(futoBackupsGetBilling).toHaveBeenCalled());

  vi.mocked(futoBackupsGetBilling).mockResolvedValue(billing());
  useBackendEventHandler().onBackendCreate(
    new SocketEvent('BackendCreate', {
      backend: {
        id: 'cloud',
        type: 'yucca',
        description: 'FUTO Backups',
        isOnline: true,
        webUrl,
      },
    }),
  );

  await expect
    .element(page.getByRole('button', { name: /^Billing/ }))
    .toBeVisible();
});

it('hides billing once the account is unlinked', async () => {
  await open(billing());
  await expect
    .element(page.getByRole('textbox', { name: 'Estimated so far' }))
    .toBeVisible();

  vi.mocked(futoBackupsGetBilling).mockRejectedValue(
    Object.assign(new Error('Not Found'), { status: 404 }),
  );
  useBackendEventHandler().onBackendDelete(
    new SocketEvent('BackendDelete', { backendId: 'cloud' }),
  );

  await expect
    .element(page.getByRole('button', { name: /^Billing/ }))
    .not.toBeInTheDocument();
});
