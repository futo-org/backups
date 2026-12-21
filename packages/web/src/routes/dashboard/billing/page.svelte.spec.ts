import type { BillingDto } from '@futo-org/backups-api-client';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { tick } from 'svelte';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  BILLING_POLL_INTERVAL_MS,
  queryClient,
} from '@futo-org/backups-orchestrator-ui';
import BillingPage from './+page.svelte';

const {
  withdrawPaymentAuthorization,
  cancelBillingSubscription,
  resumeBillingSubscription,
  startBillingCheckout,
  createBillingSubscription,
  confirmBillingSubscription,
  loadStripe,
  goto,
  retryBillingPayment,
  getBilling,
  startBillingPaymentMethod,
  replaceBillingPaymentMethod,
} = vi.hoisted(() => ({
  withdrawPaymentAuthorization: vi.fn(),
  cancelBillingSubscription: vi.fn(),
  resumeBillingSubscription: vi.fn(),
  startBillingCheckout: vi.fn(),
  createBillingSubscription: vi.fn(),
  confirmBillingSubscription: vi.fn(),
  loadStripe: vi.fn(),
  goto: vi.fn(),
  getBilling: vi.fn(),
  retryBillingPayment: vi.fn(),
  startBillingPaymentMethod: vi.fn(),
  replaceBillingPaymentMethod: vi.fn(),
}));

vi.mock('@stripe/stripe-js', () => ({ loadStripe }));

vi.mock('@futo-org/backups-api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@futo-org/backups-api-client')>()),
  getBilling,
  withdrawPaymentAuthorization,
  cancelBillingSubscription,
  resumeBillingSubscription,
  startBillingCheckout,
  createBillingSubscription,
  confirmBillingSubscription,
  retryBillingPayment,
  startBillingPaymentMethod,
  replaceBillingPaymentMethod,
}));

vi.mock('$app/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$app/navigation')>()),
  goto,
}));

const countries = [
  { code: 'DE', supported: true, route: 'provider_merchant' as const },
  { code: 'GB', supported: true, route: 'provider_merchant' as const },
  { code: 'RU', supported: false, route: null },
  { code: 'US', supported: true, route: 'self_managed' as const },
];

const fakeStripe = () => {
  let onChange:
    ((event: { empty: boolean; value: unknown }) => void) | undefined;
  const stripe = {
    elements: vi.fn(() => ({
      create: () => ({
        mount: (node: HTMLElement) => node.append('Card fields'),
        on: (_: string, handler: NonNullable<typeof onChange>) =>
          (onChange = handler),
        destroy: vi.fn(),
      }),
      submit: () => Promise.resolve({}),
    })),
    createConfirmationToken: vi.fn(() =>
      Promise.resolve({ confirmationToken: { id: 'ctoken_1' } }),
    ),
    handleNextAction: vi.fn(() => Promise.resolve({})),
  };

  loadStripe.mockResolvedValue(stripe);
  return {
    stripe,
    setFormCountry: (country: string) =>
      onChange?.({
        empty: true,
        value: { billingDetails: { address: { country } } },
      }),
    setFlatFormCountry: (country: string) =>
      onChange?.({
        empty: false,
        value: { billingDetails: { country } },
      }),
  };
};

const billing = (overrides: Partial<BillingDto> = {}): BillingDto => ({
  enabled: true,
  required: false,
  startsAt: null,
  started: false,
  pricePerTerabyteMonth: '1337',
  currency: 'usd',
  minimumCharge: 4200,
  minimumMegabyteMonths: 125_952,
  minimumMegabyteMonthsCharge: null,
  billableBytes: 0,
  gracePeriodDays: 7,
  retentionDays: 90,
  rejoinWaitDays: 30,
  status: null,
  route: null,
  currentPeriodStart: null,
  currentPeriodEnd: null,
  cancelAt: null,
  inactiveReason: null,
  paymentFailedAt: null,
  estimate: null,
  statements: [],
  activeBackups: 0,
  payer: null,
  coveredUntil: null,
  entitlement: null,
  ...overrides,
});

const data = (overrides: Record<string, unknown> = {}) => {
  const result = {
    user: null,
    showFamily: false,
    showBilling: true,
    billing: billing(),
    isReturningFromCheckout: false,
    country: null,
    isPaymentMethodUpdated: false,
    countries,
    ...overrides,
  };
  getBilling.mockResolvedValue(result.billing);

  return result;
};

const refetchWith = async (next: BillingDto) => {
  getBilling.mockResolvedValue(next);
  await queryClient.refetchQueries();
};

const cardForm = {
  publishableKey: 'pk_test_fake',
  customerSessionClientSecret: 'cuss_1',
  ipConfirmationUrl: null,
};

const chooseCountry = async (name: string) => {
  await page.getByRole('button', { name: 'Billing country' }).click();
  await page.getByRole('option', { name }).click();
};

const openCardForm = async () => {
  const stripe = fakeStripe();
  startBillingCheckout.mockResolvedValue({
    url: null,
    payment: cardForm,
  });

  await render(BillingPage, { data: data() });
  await chooseCountry('United States');
  await expect.element(page.getByText('Card fields')).toBeInTheDocument();
  return stripe;
};

describe('billing page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryClient.clear();
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']);
  });

  it('requires the displayed authorization for hosted payment and clears it when the country changes', async () => {
    const managedAuthorization = {
      authorizationVersion: 'a'.repeat(64),
      termsVersion: 'review-1',
      disclosure: 'Up to two periods can roll forward.',
      authorizationText:
        'I authorize FUTO to charge the saved method after notice.',
    };
    startBillingCheckout.mockResolvedValue({ url: null, payment: null });
    await render(BillingPage, {
      data: data({ country: 'GB', billing: billing({ managedAuthorization }) }),
    });
    const next = page.getByRole('button', { name: 'Continue to payment' });
    const consent = page.getByRole('checkbox', {
      name: managedAuthorization.authorizationText,
    });
    await expect
      .element(page.getByText(managedAuthorization.disclosure))
      .toBeVisible();
    await expect.element(consent).not.toBeChecked();
    await expect.element(next).toBeDisabled();
    await consent.click();
    await expect.element(next).toBeEnabled();
    await chooseCountry('Germany');
    await expect.element(consent).not.toBeChecked();
    await expect.element(next).toBeDisabled();
    await consent.click();
    await next.click();
    expect(startBillingCheckout).toHaveBeenCalledWith({
      country: 'DE',
      authorization: {
        accepted: true,
        version: managedAuthorization.authorizationVersion,
      },
    });
  });

  it('blocks hosted checkout while the price is unavailable and requires a fresh choice for changed terms', async () => {
    await render(BillingPage, {
      data: data({
        country: 'GB',
        billing: billing({ managedAuthorization: null }),
      }),
    });
    const next = page.getByRole('button', { name: 'Continue to payment' });
    await expect
      .element(
        page.getByText('Pricing is unavailable. Refresh Billing to try again.'),
      )
      .toBeVisible();
    await expect.element(next).toBeDisabled();
    const offer = {
      authorizationVersion: 'a'.repeat(64),
      termsVersion: 'review-1',
      disclosure: 'Minimum charge of $3.00',
      authorizationText: 'I authorize future direct charges.',
    };
    await refetchWith(billing({ managedAuthorization: offer }));
    const consent = page.getByRole('checkbox', {
      name: offer.authorizationText,
    });
    await consent.click();
    await expect.element(next).toBeEnabled();
    await refetchWith(
      billing({
        managedAuthorization: {
          ...offer,
          authorizationVersion: 'b'.repeat(64),
          disclosure: 'Minimum charge of $4.00',
        },
      }),
    );
    await expect
      .element(page.getByText('Minimum charge of $4.00'))
      .toBeVisible();
    await expect.element(consent).not.toBeChecked();
    await expect.element(next).toBeDisabled();
    expect(startBillingCheckout).not.toHaveBeenCalled();
  });

  it('withdraws permission without cancelling the subscription', async () => {
    const active = billing({
      status: 'active',
      route: 'provider_merchant',
      currentPeriodEnd: '2027-02-01T00:00:00.000Z',
    });
    await render(BillingPage, {
      data: data({
        billing: { ...active, paymentAuthorizationId: 'authorization-1' },
      }),
    });
    const button = page.getByRole('button', {
      name: 'Withdraw direct payment authorization',
    });
    await expect.element(button).toBeVisible();
    getBilling.mockResolvedValue(active);
    await button.click();
    await expect.element(button).not.toBeInTheDocument();
    expect(withdrawPaymentAuthorization).toHaveBeenCalledWith(
      'authorization-1',
    );
    expect(cancelBillingSubscription).not.toHaveBeenCalled();
  });

  it('says what subscribing agrees to, and links to the terms and the privacy notice', async () => {
    await render(BillingPage, { data: data() });

    await expect
      .element(page.getByText(/FUTO does not receive your card details/))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole('link', { name: 'Terms' }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole('link', { name: 'Privacy' }))
      .toBeInTheDocument();
  });

  it('checks again by itself while Stripe confirms the payment, without offering a second checkout', async () => {
    vi.useFakeTimers({ toFake: ['setInterval'] });

    try {
      await render(BillingPage, {
        data: data({ isReturningFromCheckout: true }),
      });

      await expect
        .element(page.getByText(/Checking again in a few seconds/))
        .toBeInTheDocument();
      await expect
        .element(page.getByRole('button', { name: 'Continue to payment' }))
        .not.toBeInTheDocument();

      getBilling.mockResolvedValue(billing({ status: 'active' }));
      await vi.advanceTimersByTimeAsync(BILLING_POLL_INTERVAL_MS);

      await expect
        .element(page.getByText("You're subscribed"))
        .toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers checkout again when an earlier payment was never finished', async () => {
    await render(BillingPage, {
      data: data({ billing: billing({ status: 'new' }) }),
    });

    await expect
      .element(page.getByRole('button', { name: 'Billing country' }))
      .toBeInTheDocument();
  });

  it("thanks the user once Stripe's page has confirmed the subscription", async () => {
    await render(BillingPage, {
      data: data({
        isReturningFromCheckout: true,
        billing: billing({ status: 'active' }),
      }),
    });

    await expect
      .element(page.getByText("You're subscribed"))
      .toBeInTheDocument();
  });

  it('puts focus on the country when it is missing', async () => {
    await render(BillingPage, { data: data() });

    await page.getByRole('button', { name: 'Continue to payment' }).click();

    await expect
      .element(page.getByText('Select the country of your billing address'))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole('button', { name: 'Billing country' }))
      .toHaveFocus();
  });

  it("starts with the country from the browser's language", async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB', 'en']);

    await render(BillingPage, { data: data() });

    await expect
      .element(page.getByText(/Sold through Link, by Stripe/))
      .toBeInTheDocument();
  });

  it("starts with the country the user chose before leaving Stripe's page", async () => {
    await render(BillingPage, { data: data({ country: 'DE' }) });

    await expect
      .element(page.getByText(/Sold through Link, by Stripe/))
      .toBeInTheDocument();
  });

  it('ignores a country in the link that checkout does not offer', async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB', 'en']);

    await render(BillingPage, { data: data({ country: 'x' }) });

    await expect
      .element(page.getByText(/Sold through Link, by Stripe/))
      .toBeInTheDocument();
  });

  it('says a country cannot pay as soon as it is chosen, without starting checkout', async () => {
    await render(BillingPage, { data: data() });

    await chooseCountry('Russia');

    await expect
      .element(page.getByText(/FUTO Backups cannot take payments from/))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole('button', { name: 'Continue to payment' }))
      .not.toBeInTheDocument();
    expect(startBillingCheckout).not.toHaveBeenCalled();
  });

  it('explains that Stripe sells to a merchant-of-record country, and opens nothing until the user continues', async () => {
    await render(BillingPage, { data: data() });

    await chooseCountry('Germany');

    await expect
      .element(page.getByText(/Sold through Link, by Stripe/))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole('button', { name: 'Continue to payment' }))
      .toBeInTheDocument();
    expect(startBillingCheckout).not.toHaveBeenCalled();
  });

  it('shows the card form inside the page as soon as a self-payment country is chosen', async () => {
    await openCardForm();

    expect(startBillingCheckout).toHaveBeenCalledWith({ country: 'US' });
    await expect
      .element(page.getByRole('button', { name: 'Continue to payment' }))
      .not.toBeInTheDocument();
  });

  it('opens the card form without a separate request to confirm the IP address', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch');
    onTestFinished(() => fetched.mockRestore());

    await openCardForm();

    expect(fetched).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('offers a reload when the card form fails to load', async () => {
    loadStripe.mockRejectedValue(new Error('Failed to load Stripe.js'));
    startBillingCheckout.mockResolvedValue({
      url: null,
      payment: cardForm,
    });

    await render(BillingPage, { data: data() });
    await chooseCountry('United States');

    await expect
      .element(
        page.getByText(
          'The payment form could not load. Reload the page to try again.',
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole('button', { name: 'Reload page' }))
      .toBeInTheDocument();
  });

  it("subscribes with the card form's token and thanks the user", async () => {
    await openCardForm();
    createBillingSubscription.mockResolvedValue({
      status: 'active',
      subscription: 'sub_1',
      clientSecret: null,
    });
    getBilling.mockResolvedValue(billing({ status: 'active' }));

    await page.getByRole('button', { name: 'Subscribe' }).click();

    await expect
      .element(page.getByText("You're subscribed"))
      .toBeInTheDocument();
    expect(createBillingSubscription).toHaveBeenCalledWith({
      country: 'US',
      confirmationToken: 'ctoken_1',
    });
  });

  it('checks again by itself after a card payment until Stripe has confirmed the subscription', async () => {
    await openCardForm();
    createBillingSubscription.mockResolvedValue({
      status: 'active',
      subscription: 'sub_1',
      clientSecret: null,
    });
    getBilling.mockResolvedValue(billing({ status: 'new' }));
    vi.useFakeTimers({ toFake: ['setInterval'] });

    try {
      await page.getByRole('button', { name: 'Subscribe' }).click();

      await expect
        .element(page.getByText(/Checking again in a few seconds/))
        .toBeInTheDocument();
      await expect
        .element(page.getByRole('button', { name: 'Subscribe' }))
        .not.toBeInTheDocument();

      getBilling.mockResolvedValue(billing({ status: 'active' }));
      await vi.advanceTimersByTimeAsync(BILLING_POLL_INTERVAL_MS);

      await expect
        .element(page.getByText("You're subscribed"))
        .toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets the bank check the card, then finishes the payment', async () => {
    const { stripe } = await openCardForm();
    createBillingSubscription.mockResolvedValue({
      status: 'requires_action',
      subscription: 'sub_1',
      clientSecret: 'seti_secret',
    });

    confirmBillingSubscription.mockResolvedValue({
      status: 'active',
      subscription: 'sub_1',
      clientSecret: null,
    });
    getBilling.mockResolvedValue(billing({ status: 'active' }));

    await page.getByRole('button', { name: 'Subscribe' }).click();

    await expect
      .element(page.getByText("You're subscribed"))
      .toBeInTheDocument();
    expect(stripe.handleNextAction).toHaveBeenCalledWith({
      clientSecret: 'seti_secret',
    });

    expect(confirmBillingSubscription).toHaveBeenCalledWith({
      subscription: 'sub_1',
    });
  });

  it.each([
    {
      when: 'the user cancels the bank check',
      handleNextAction: { error: { message: 'Authentication cancelled' } },
      confirmed: 'active',
    },
    {
      when: 'the bank check is still not done',
      handleNextAction: {},
      confirmed: 'requires_action',
    },
  ])(
    'does not say the user is subscribed when $when',
    async ({ handleNextAction, confirmed }) => {
      const { stripe } = await openCardForm();
      stripe.handleNextAction.mockResolvedValue(handleNextAction);
      createBillingSubscription.mockResolvedValue({
        status: 'requires_action',
        subscription: 'sub_1',
        clientSecret: 'seti_secret',
      });

      confirmBillingSubscription.mockResolvedValue({
        status: confirmed,
        subscription: 'sub_1',
        clientSecret: confirmed === 'active' ? null : 'seti_secret',
      });

      await page.getByRole('button', { name: 'Subscribe' }).click();

      await expect
        .element(page.getByText('The payment did not go through. Try again.'))
        .toBeInTheDocument();
      await expect
        .element(page.getByText("You're subscribed"))
        .not.toBeInTheDocument();
    },
  );

  it('holds the payment while the card form names another country', async () => {
    const { setFormCountry } = await openCardForm();

    setFormCountry('US');
    setFormCountry('GB');

    await expect
      .element(page.getByText(/The billing country must be/))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole('button', { name: 'Subscribe' }))
      .toBeDisabled();
    expect(createBillingSubscription).not.toHaveBeenCalled();
  });

  it('reads the country Stripe reports outside the address', async () => {
    const { setFlatFormCountry } = await openCardForm();

    setFlatFormCountry('GB');

    await expect
      .element(page.getByRole('button', { name: 'Subscribe' }))
      .toBeDisabled();
  });

  it('does not warn about the country the card form starts from before it applies the chosen one', async () => {
    const { setFormCountry } = await openCardForm();

    setFormCountry('GB');
    await tick();

    await expect
      .element(page.getByText(/The billing country must be/))
      .not.toBeInTheDocument();
  });

  it('keeps the card form open and shows why when the payment fails', async () => {
    await openCardForm();
    createBillingSubscription.mockRejectedValue({
      data: { message: 'Your card was declined.' },
    });

    await page.getByRole('button', { name: 'Subscribe' }).click();

    await expect
      .element(page.getByText('Your card was declined.', { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole('button', { name: 'Subscribe' }))
      .toBeInTheDocument();
  });

  it("swaps the card form for Stripe's page when the country changes to one paid there", async () => {
    await openCardForm();

    await chooseCountry('Germany');

    await expect.element(page.getByText('Card fields')).not.toBeInTheDocument();
    await expect
      .element(page.getByRole('button', { name: 'Continue to payment' }))
      .toBeInTheDocument();
  });

  it('shows the estimate with the usage in the largest unit that fits', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          status: 'active',
          estimate: {
            amount: 670,
            currency: 'usd',
            megabyteMonths: 1_065_183,
            carriedOverMegabyteMonths: 0,
          },
        }),
      }),
    });

    await expect.element(page.getByText('Estimated so far')).toBeVisible();
    await expect.element(page.getByText(/\$6\.70/)).toBeVisible();
    await expect.element(page.getByText('1.07 TB-months')).toBeVisible();
    await expect
      .element(page.getByRole('link', { name: 'Usage by day' }))
      .toHaveAttribute('href', '/dashboard/billing/usage');
  });

  it('shows the starting price, the price per TB and the billing unit before subscribing', async () => {
    await render(BillingPage, { data: data() });

    await expect
      .element(page.getByText(/\S*\$1\.68 for 125\.95 GB included/))
      .toBeVisible();
    await expect
      .element(page.getByText(/\$13\.37 per TB after that/))
      .toBeVisible();
    await expect
      .element(page.getByText('Billed monthly, per MB'))
      .toBeVisible();
  });

  it('shows the price to subscribers too', async () => {
    await render(BillingPage, {
      data: data({ billing: billing({ status: 'active' }) }),
    });

    await expect
      .element(page.getByText(/\$13\.37 per TB after that/))
      .toBeVisible();
  });

  it('shows a price finer than a cent without rounding it', async () => {
    await render(BillingPage, {
      data: data({ billing: billing({ pricePerTerabyteMonth: '1337.5' }) }),
    });

    await expect
      .element(page.getByText(/\$13\.375 per TB after that/))
      .toBeVisible();
  });

  it('shows the flat charge for the included minimum when there is one', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          pricePerTerabyteMonth: '650',
          minimumMegabyteMonths: 500_000,
          minimumMegabyteMonthsCharge: 300,
        }),
      }),
    });

    await expect
      .element(page.getByText(/\S*\$3\.00 for 500 GB included/))
      .toBeVisible();
    await expect
      .element(page.getByText(/\$6\.50 per TB after that/))
      .toBeVisible();
  });

  it('estimates the monthly cost for the size on the slider, from 1 GB', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          pricePerTerabyteMonth: '650',
          minimumMegabyteMonths: 500_000,
          minimumMegabyteMonthsCharge: 300,
        }),
      }),
    });

    const slider = page.getByRole('slider', { name: 'Estimated size' });
    await expect.element(slider).toHaveAttribute('aria-valuetext', '1 GB');
    await expect
      .element(page.getByText(/^\S*\$3\.00 per month$/))
      .toBeVisible();

    (slider.element() as HTMLElement).focus();
    await userEvent.keyboard('{ArrowRight}');
    await expect.element(slider).toHaveAttribute('aria-valuetext', '100 GB');

    await userEvent.keyboard('{ArrowRight}'.repeat(9));
    await expect.element(slider).toHaveAttribute('aria-valuetext', '1 TB');
    await expect
      .element(page.getByText(/^\S*\$6\.25 per month$/))
      .toBeVisible();

    await userEvent.keyboard('{ArrowRight}');
    await expect.element(slider).toHaveAttribute('aria-valuetext', '1.25 TB');

    await userEvent.keyboard('{ArrowRight}'.repeat(9));
    await expect.element(slider).toHaveAttribute('aria-valuetext', '5 TB');
    await expect
      .element(page.getByText(/^\S*\$32\.25 per month$/))
      .toBeVisible();

    await userEvent.keyboard('{ArrowRight}');
    await expect.element(slider).toHaveAttribute('aria-valuetext', '6 TB');
  });

  it('estimates the monthly cost for any size typed in', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          pricePerTerabyteMonth: '650',
          minimumMegabyteMonths: 500_000,
          minimumMegabyteMonthsCharge: 300,
        }),
      }),
    });

    const slider = page.getByRole('slider', { name: 'Estimated size' });
    (slider.element() as HTMLElement).focus();
    await userEvent.keyboard('{ArrowRight}'.repeat(10));

    const amount = page.getByRole('textbox', { name: 'Estimated size' });
    await expect.element(amount).toHaveValue('1');

    await userEvent.clear(amount);
    await userEvent.type(amount, '3.3');
    await expect.element(amount).toHaveValue('3.3');
    await expect.element(slider).toHaveAttribute('aria-valuetext', '3.5 TB');
    await expect
      .element(page.getByText(/^\S*\$21\.20 per month$/))
      .toBeVisible();
  });

  it.each(['3 TB', '-1', 'Infinity', ''])(
    'asks for a valid size instead of estimating a cost for %j',
    async (typed) => {
      await render(BillingPage, {
        data: data({
          billing: billing({
            pricePerTerabyteMonth: '650',
            minimumMegabyteMonths: 500_000,
            minimumMegabyteMonthsCharge: 300,
          }),
        }),
      });

      const amount = page.getByRole('textbox', { name: 'Estimated size' });
      await userEvent.clear(amount);
      if (typed) {
        await userEvent.type(amount, typed);
      }

      await expect
        .element(page.getByText('Enter a size of 0 or more, like 1.5'))
        .toBeVisible();
      await expect
        .element(page.getByText('Estimated cost'))
        .not.toBeInTheDocument();

      await userEvent.clear(amount);
      await userEvent.type(amount, '0,5');
      await expect
        .element(page.getByText('Enter a size of 0 or more, like 1.5'))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByText(/^\S*\$3\.00 per month$/))
        .toBeVisible();
    },
  );

  it('estimates the monthly cost for the storage in use now', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          pricePerTerabyteMonth: '650',
          minimumMegabyteMonths: 500_000,
          minimumMegabyteMonthsCharge: 300,
          billableBytes: 2_300_000_000_000,
        }),
      }),
    });

    await expect
      .element(page.getByText('For the 2.3 TB you store now'))
      .toBeVisible();
    await expect
      .element(page.getByText(/^Estimated \S*\$14\.70 per month$/))
      .toBeVisible();
  });

  it('rounds the estimate once, like the bill, when the minimum has no charge of its own', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          pricePerTerabyteMonth: '1337',
          minimumMegabyteMonths: 125_952,
          minimumMegabyteMonthsCharge: null,
          billableBytes: 200_100_000_000,
        }),
      }),
    });

    await expect
      .element(page.getByText('For the 200.1 GB you store now'))
      .toBeVisible();
    await expect
      .element(page.getByText(/^Estimated \S*\$2\.68 per month$/))
      .toBeVisible();
  });

  it('leaves out the estimate for storage in use when there is none', async () => {
    await render(BillingPage, { data: data() });

    await expect
      .element(page.getByText(/you store now/))
      .not.toBeInTheDocument();
  });

  it('shows only the price per TB when there is no minimum', async () => {
    await render(BillingPage, {
      data: data({ billing: billing({ minimumMegabyteMonths: 0 }) }),
    });

    await expect.element(page.getByText(/^\S*\$13\.37 per TB$/)).toBeVisible();
    await expect
      .element(page.getByText(/ GB included/))
      .not.toBeInTheDocument();
  });

  it.each([
    [
      'the price cannot be read',
      { pricePerTerabyteMonth: null, currency: null },
    ],
    ['someone else pays', { payer: { name: 'Alex', backupsAllowed: true } }],
  ])('shows no price when %s', async (_, overrides) => {
    await render(BillingPage, {
      data: data({ billing: billing(overrides) }),
    });

    await expect
      .element(page.getByText('Billed monthly, per MB'))
      .not.toBeInTheDocument();
  });

  it('says storage is free until billing starts and when it gets charged', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          required: true,
          startsAt: '2099-01-15T00:00:00.000Z',
        }),
      }),
    });

    await expect
      .element(
        page.getByText(/Your storage is free until .*15.*2099 \(UTC\)\./),
      )
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          'From then on, we count the storage you use and charge for it at the end of each monthly billing period.',
        ),
      )
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          /If you owe less than \S*\$42\.00, we wait and add it to a later bill, unless your subscription is ending\./,
        ),
      )
      .toBeVisible();
  });

  it('shows usage carried over from earlier periods as not charged yet', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          status: 'active',
          estimate: {
            amount: 670,
            currency: 'usd',
            megabyteMonths: 33,
            carriedOverMegabyteMonths: 1_065_183,
          },
        }),
      }),
    });

    await expect
      .element(
        page.getByText(/Includes usage from earlier periods, not charged yet/),
      )
      .toBeVisible();
  });

  it('shows statement totals in the minor units of their currency', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          statements: [
            {
              id: 'statement-1',
              status: 'paid',
              periodStart: '2026-10-01T00:00:00.000Z',
              periodEnd: '2026-11-01T00:00:00.000Z',
              megabyteMonths: 1000,
              carriedOverMegabyteMonths: 0,
              carriedForward: false,
              subtotal: 500,
              tax: 0,
              total: 500,
              currency: 'jpy',
              documentUrl: 'https://invoices.example/in_1.pdf',
            },
          ],
        }),
      }),
    });

    await expect.element(page.getByText(/500/)).toBeInTheDocument();
    await expect
      .element(page.getByRole('link', { name: '1 GB-months' }))
      .toHaveAttribute(
        'href',
        '/dashboard/billing/usage?period=2026-10-01T00%3A00%3A00.000Z',
      );

    await expect.element(page.getByText(/¥5(?!\d)/)).not.toBeInTheDocument();
    await expect
      .element(page.getByRole('link', { name: 'Invoice' }))
      .toHaveAttribute('href', 'https://invoices.example/in_1.pdf');
  });

  it('says which statements carried their usage forward and which charged usage from earlier periods', async () => {
    const statement = {
      status: 'paid',
      megabyteMonths: 512_000,
      subtotal: 0,
      tax: 0,
      currency: 'usd',
      documentUrl: null,
    };

    await render(BillingPage, {
      data: data({
        billing: billing({
          statements: [
            {
              ...statement,
              id: 'charged',
              periodStart: '2026-10-04T00:00:00.000Z',
              periodEnd: '2026-11-04T00:00:00.000Z',
              carriedOverMegabyteMonths: 1_024_000,
              carriedForward: false,
              total: 952,
            },
            {
              ...statement,
              id: 'carried',
              periodStart: '2026-09-04T00:00:00.000Z',
              periodEnd: '2026-10-04T00:00:00.000Z',
              carriedOverMegabyteMonths: 0,
              carriedForward: true,
              total: 0,
            },
          ],
        }),
      }),
    });

    const charged = page.getByRole('row').filter({ hasText: 'US$9.52' });
    const carried = page.getByRole('row').filter({ hasText: 'US$0.00' });
    await expect
      .element(charged.getByText(/^\+ 1\.02\sTB-months carried over$/))
      .toBeVisible();
    await expect
      .element(charged.getByText('Carried to next period'))
      .not.toBeInTheDocument();
    await expect
      .element(carried.getByText('Carried to next period'))
      .toBeVisible();
    await expect
      .element(carried.getByText(/carried over/))
      .not.toBeInTheDocument();
  });

  it.each([
    {
      status: 'active' as const,
      paymentFailedAt: '2026-12-03T12:00:00Z',
    },
    {
      status: 'inactive' as const,
      inactiveReason: 'payment_failed' as const,
      paymentFailedAt: '2026-12-01T12:00:00Z',
    },
  ])(
    'offers to fix payment details when a payment failed and the subscription is $status',
    async (failure) => {
      startBillingPaymentMethod.mockRejectedValue(new Error('offline'));
      await render(BillingPage, { data: data({ billing: billing(failure) }) });

      await page.getByRole('button', { name: 'Fix payment details' }).click();

      expect(startBillingPaymentMethod).toHaveBeenCalled();
      await expect
        .element(page.getByRole('button', { name: 'Manage subscription' }))
        .toBeVisible();
    },
  );

  it('takes the new card on the page for a self-managed subscription, then says the payment was received', async () => {
    fakeStripe();
    const failing = billing({
      status: 'active',
      route: 'self_managed',
      paymentFailedAt: '2026-12-03T12:00:00Z',
    });

    startBillingPaymentMethod.mockResolvedValue({
      url: null,
      form: { ...cardForm, country: 'US' },
    });

    replaceBillingPaymentMethod.mockResolvedValue({
      status: 'replaced',
      setupIntent: 'seti_1',
      clientSecret: null,
    });

    await render(BillingPage, {
      data: data({ billing: failing }),
    });

    await page.getByRole('button', { name: 'Fix payment details' }).click();
    await expect.element(page.getByText('Card fields')).toBeVisible();
    getBilling.mockResolvedValue({ ...failing, paymentFailedAt: null });
    await page.getByRole('button', { name: 'Pay and save card' }).click();

    expect(replaceBillingPaymentMethod).toHaveBeenCalledWith({
      confirmationToken: 'ctoken_1',
    });

    await expect.element(page.getByText('Payment received')).toBeVisible();
  });

  it('warns someone whose storage nobody pays for that their backups are at risk', async () => {
    const atRisk = billing({
      required: true,
      retentionDays: 30,
      activeBackups: 2,
    });

    await render(BillingPage, {
      data: data({ billing: atRisk }),
    });

    await expect
      .element(page.getByText('Your 2 backups are at risk'))
      .toBeVisible();
    await expect.element(page.getByText(/for 30 days/)).toBeVisible();

    await refetchWith({ ...atRisk, required: false });
    await expect.element(page.getByText(/at risk/)).not.toBeInTheDocument();

    await refetchWith({ ...atRisk, activeBackups: 0 });

    await expect.element(page.getByText(/at risk/)).not.toBeInTheDocument();
  });

  it.each([
    [
      { endsAt: '2027-03-01T00:00:00.000Z' },
      /^All of your storage is free until .*2027 \(UTC\)\.$/,
    ],
    [{ endsAt: null }, /^All of your storage is free\.$/],
  ])('shows free storage %o', async (entitlement, text) => {
    await render(BillingPage, {
      data: data({ billing: billing({ entitlement }) }),
    });

    await expect.element(page.getByText(text)).toBeVisible();
  });

  it.each([
    {
      status: 'active' as const,
      paymentFailedAt: '2026-12-03T12:00:00Z',
    },
    {
      status: 'inactive' as const,
      inactiveReason: 'payment_failed' as const,
      paymentFailedAt: '2026-12-01T12:00:00Z',
    },
  ])(
    'keeps backups going after a failed payment while storage is free and the subscription is $status',
    async (failure) => {
      await render(BillingPage, {
        data: data({
          billing: billing({ ...failure, entitlement: { endsAt: null } }),
        }),
      });

      await expect
        .element(page.getByText(/so your backups continue/))
        .toBeVisible();
      await expect
        .element(page.getByRole('button', { name: 'Fix payment details' }))
        .toBeVisible();
      await expect.element(page.getByText(/pause/)).not.toBeInTheDocument();
    },
  );

  it('does not tell a cancelling subscriber to delete backups while storage is free', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          status: 'active',
          currentPeriodEnd: '2026-12-31T12:00:00Z',
          cancelAt: '2026-12-31T12:00:00Z',
          activeBackups: 3,
          entitlement: { endsAt: null },
        }),
      }),
    });

    await expect
      .element(page.getByText(/Your subscription ends on/))
      .toBeVisible();
    await expect
      .element(page.getByText(/still being charged/))
      .not.toBeInTheDocument();
  });

  it("words free storage as the family's when someone else pays", async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          payer: { name: 'Ada', backupsAllowed: true },
          entitlement: { endsAt: null },
        }),
      }),
    });

    await expect
      .element(page.getByText("All of your family's storage is free."))
      .toBeVisible();
  });

  it('shows a subscription offer without hiding access warnings, and warns before cancellation', async () => {
    const offer = {
      endsAt: null,
      freeGigabytes: 250,
      overQuota: false,
      active: false,
    };
    const account = billing({
      required: true,
      activeBackups: 1,
      billableBytes: 150_000_000_000,
      subscriptionEntitlement: offer,
    });
    await render(BillingPage, { data: data({ billing: account }) });

    await expect
      .element(page.getByText('Subscribe to get 250 GB of free storage.'))
      .toBeVisible();
    await expect.element(page.getByText(/at risk/)).toBeVisible();
    await expect
      .element(page.getByText(/^Estimated \S*\$0\.00 per month$/))
      .toBeVisible();

    await refetchWith({
      ...account,
      status: 'active',
      cancelAt: '2027-01-31T00:00:00Z',
      subscriptionEntitlement: { ...offer, active: true },
    });
    await expect
      .element(
        page.getByText('Your subscription includes 250 GB of free storage.'),
      )
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          'Backups and restores stop when your subscription ends.',
        ),
      )
      .toBeVisible();
    await expect
      .element(page.getByText(/still being charged/))
      .not.toBeInTheDocument();
  });

  it('shows the expiration of the free allowance even with a larger subscriber offer', async () => {
    const allowance = {
      freeGigabytes: 50,
      overQuota: false,
      endsAt: '2027-01-31T00:00:00Z',
    };
    await render(BillingPage, {
      data: data({
        billing: billing({
          entitlement: allowance,
          storageAllowance: allowance,
          subscriptionEntitlement: {
            freeGigabytes: 100,
            active: false,
            endsAt: null,
          },
        }),
      }),
    });
    await expect
      .element(
        page.getByText(
          /Without a subscription, the allowance is 50 GB until .*2027/,
        ),
      )
      .toBeVisible();
    await expect
      .element(page.getByText(/Subscribe to get 100 GB/))
      .toBeVisible();
  });

  it('warns about the continuing base charge on cancellation unless a separate waiver covers usage', async () => {
    const grant = {
      freeGigabytes: 250,
      active: true,
      keepMinimum: true,
      overQuota: false,
      endsAt: null,
    };
    const account = billing({
      status: 'active',
      cancelAt: '2027-01-31T00:00:00Z',
      billableBytes: 0,
      activeBackups: 0,
      subscriptionEntitlement: grant,
    });
    await render(BillingPage, { data: data({ billing: account }) });
    const baseWarning = page.getByText(
      /the base price still applies until your subscription ends/,
    );
    await expect.element(baseWarning).toBeVisible();
    const waived = {
      ...account,
      activeBackups: 1,
      billableBytes: 50_000_000_000,
      subscriptionEntitlement: { ...grant, minimumWaivedGigabytes: 50 },
    };
    await refetchWith(waived);
    await expect.element(baseWarning).not.toBeInTheDocument();
    await refetchWith({ ...waived, billableBytes: 50_000_000_001 });
    await expect.element(baseWarning).toBeVisible();
    await expect
      .element(page.getByText(/delete .* to avoid extra charges/))
      .not.toBeInTheDocument();
  });

  it('adds a bonus to the base storage and keeps the base charge in the monthly estimate', async () => {
    const account = billing({
      required: true,
      pricePerTerabyteMonth: '650',
      minimumMegabyteMonths: 500_000,
      minimumMegabyteMonthsCharge: 300,
      billableBytes: 100_000_000_000,
      subscriptionEntitlement: {
        endsAt: null,
        active: false,
        freeGigabytes: 250,
        keepMinimum: true,
      },
    });
    await render(BillingPage, { data: data({ billing: account }) });
    await expect
      .element(
        page.getByText('Subscribe to get an extra 250 GB at the base price.'),
      )
      .toBeVisible();
    await expect
      .element(page.getByText(/\$3\.00 for 750 GB included/))
      .toBeVisible();
    await expect
      .element(page.getByText(/^Estimated \S*\$3\.00 per month$/))
      .toBeVisible();
    const amount = page.getByRole('textbox', { name: 'Estimated size' });
    await userEvent.clear(amount);
    await userEvent.type(amount, '750');
    await expect
      .element(page.getByText(/^\S*\$3\.00 per month$/))
      .toBeVisible();
    await userEvent.clear(amount);
    await userEvent.type(amount, '1750');
    await expect
      .element(page.getByText(/^\S*\$9\.50 per month$/))
      .toBeVisible();

    await refetchWith({
      ...account,
      status: 'active',
      subscriptionEntitlement: {
        endsAt: null,
        active: true,
        freeGigabytes: 250,
        keepMinimum: true,
        minimumWaivedGigabytes: 100,
        minimumWaivedUntil: '2027-01-31T00:00:00Z',
      },
    });
    await expect
      .element(
        page.getByText('Your plan includes an extra 250 GB at the base price.'),
      )
      .toBeVisible();
    await expect
      .element(page.getByText(/waived up to 100 GB of storage until .*2027/))
      .toBeVisible();
    await expect
      .element(page.getByText(/^Estimated \S*\$0\.00 per month$/))
      .toBeVisible();
  });

  it('asks a paused subscriber to fix payment without asking them to subscribe again', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          status: 'inactive',
          inactiveReason: 'payment_failed',
          subscriptionEntitlement: {
            active: false,
            endsAt: null,
            freeGigabytes: 250,
          },
        }),
      }),
    });
    await expect
      .element(page.getByText(/Update your payment details to resume/))
      .toBeVisible();
    await expect
      .element(page.getByText(/Subscribe to get/))
      .not.toBeInTheDocument();
  });

  it('keeps the base price with unlimited bonus storage', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          minimumMegabyteMonths: 500_000,
          minimumMegabyteMonthsCharge: 300,
          subscriptionEntitlement: {
            active: true,
            endsAt: null,
            keepMinimum: true,
          },
          status: 'active',
          billableBytes: 2_000_000_000_000,
        }),
      }),
    });
    await expect
      .element(page.getByText(/\$3\.00 for unlimited storage/))
      .toBeVisible();
    await expect
      .element(page.getByText(/^Estimated \S*\$3\.00 per month$/))
      .toBeVisible();
    await expect
      .element(page.getByText(/per TB after that/))
      .not.toBeInTheDocument();
  });

  it('applies free storage before the minimum and warns when the allowance is exceeded', async () => {
    const covered = billing({
      required: true,
      activeBackups: 1,
      pricePerTerabyteMonth: '650',
      billableBytes: 100_000_000_000,
      entitlement: { endsAt: null, freeGigabytes: 100, overQuota: false },
    });
    await render(BillingPage, { data: data({ billing: covered }) });

    await expect
      .element(page.getByText('You have 100 GB of free storage.'))
      .toBeVisible();
    await expect.element(page.getByText('First 100 GB free')).toBeVisible();
    await expect.element(page.getByText('Subscribe (optional)')).toBeVisible();
    await expect
      .element(page.getByText(/^Estimated \S*\$0\.00 per month$/))
      .toBeVisible();
    await expect.element(page.getByText(/at risk/)).not.toBeInTheDocument();

    await refetchWith({
      ...covered,
      billableBytes: 1_100_000_000_000,
      entitlement: null,
      storageAllowance: { endsAt: null, freeGigabytes: 100, overQuota: true },
    });
    await expect
      .element(page.getByText('Storage usage exceeds the free allowance.'))
      .toBeVisible();
    await expect
      .element(page.getByText('Subscribe (optional)'))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText(/^Estimated \S*\$6\.50 per month$/))
      .toBeVisible();
    await expect.element(page.getByText(/at risk/)).toBeVisible();
  });

  it('does not put backups at risk while storage is free', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          required: true,
          activeBackups: 1,
          billableBytes: 2_000_000_000_000,
          entitlement: { endsAt: null },
        }),
      }),
    });

    await expect
      .element(page.getByText('All of your storage is free.'))
      .toBeVisible();
    await expect
      .element(page.getByText(/^Estimated \S*\$0\.00 per month$/))
      .toBeVisible();
    await expect.element(page.getByText(/at risk/)).not.toBeInTheDocument();
  });

  it('tells someone who left a family today that their backups continue until 00:00 UTC', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          required: true,
          activeBackups: 1,
          coveredUntil: '2026-12-08T00:00:00Z',
        }),
      }),
    });

    await expect
      .element(page.getByText(/your backups will continue until 00:00 UTC/))
      .toBeVisible();
    await expect
      .element(page.getByText(/have stopped/))
      .not.toBeInTheDocument();
  });

  it('marks a statement that is not final as a preview before tax, without an invoice', async () => {
    const statement = {
      id: 'statement-1',
      status: 'draft',
      periodStart: '2026-10-01T00:00:00.000Z',
      periodEnd: '2026-11-01T00:00:00.000Z',
      megabyteMonths: 1000,
      carriedOverMegabyteMonths: 0,
      carriedForward: false,
      subtotal: 500,
      tax: 0,
      total: 500,
      currency: 'usd',
      documentUrl: null,
    };

    await render(BillingPage, {
      data: data({
        billing: billing({
          status: 'active',
          route: 'provider_merchant',
          statements: [statement],
        }),
      }),
    });

    await expect.element(page.getByText('Preview')).toBeVisible();
    await expect.element(page.getByText('before tax')).toBeVisible();

    await refetchWith(
      billing({
        status: 'active',
        route: 'provider_merchant',
        statements: [{ ...statement, status: 'paid' }],
      }),
    );

    await expect.element(page.getByText('Preview')).not.toBeInTheDocument();
  });

  it('retries the payment once when the user returns with a new card', async () => {
    retryBillingPayment.mockResolvedValue(billing({ status: 'active' }));

    await render(BillingPage, {
      data: data({
        isPaymentMethodUpdated: true,
        billing: billing({ status: 'active' }),
      }),
    });

    await expect.element(page.getByText('Payment received')).toBeVisible();
    expect(retryBillingPayment).toHaveBeenCalledTimes(1);
    expect(goto).toHaveBeenCalledWith('/dashboard/billing', {
      replaceState: true,
    });
  });

  it('does not say the payment was received when the new card is declined', async () => {
    retryBillingPayment.mockRejectedValue(new Error('declined'));

    await render(BillingPage, {
      data: data({
        isPaymentMethodUpdated: true,
        billing: billing({
          status: 'active',
          paymentFailedAt: '2026-12-03T12:00:00Z',
        }),
      }),
    });

    await expect.element(page.getByText(/Something went wrong/)).toBeVisible();
    await expect
      .element(page.getByText('Payment received'))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole('button', { name: 'Fix payment details' }))
      .toBeVisible();
  });

  it('says how many days backups continue after a failed payment', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          status: 'active',
          paymentFailedAt: '2026-12-03T12:00:00Z',
          gracePeriodDays: 7,
        }),
      }),
    });

    await expect
      .element(page.getByText(/We pause backups 7 days after a failed payment/))
      .toBeVisible();
  });

  it('links to every FUTO payment', async () => {
    await render(BillingPage, { data: data() });

    await expect
      .element(
        page.getByRole('link', { name: 'Manage all of your FUTO payments' }),
      )
      .toHaveAttribute('href', 'https://pay.futo.org/account');
  });

  it('offers the countries the server accepts, by name', async () => {
    await render(BillingPage, {
      data: data(),
    });

    await page.getByRole('button', { name: 'Billing country' }).click();

    await expect
      .element(page.getByRole('option', { name: 'United Kingdom' }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole('option', { name: 'Russia' }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole('option', { name: 'France' }))
      .not.toBeInTheDocument();
  });

  it.each([
    [
      1,
      'You are still being charged for 1 active backup, delete it to avoid extra charges.',
    ],
    [
      3,
      'You are still being charged for 3 active backups, delete them to avoid extra charges.',
    ],
  ])(
    'warns that %i active backups still cost money after cancelling',
    async (activeBackups, warning) => {
      await render(BillingPage, {
        data: data({
          billing: billing({
            status: 'active',
            currentPeriodEnd: '2026-12-31T12:00:00Z',
            cancelAt: '2026-12-31T12:00:00Z',
            activeBackups,
          }),
        }),
      });

      await expect.element(page.getByText(warning)).toBeVisible();
    },
  );

  it('does not warn about active backups when there are none, or nothing is cancelled', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          status: 'active',
          cancelAt: '2026-12-31T12:00:00Z',
        }),
      }),
    });

    await expect
      .element(page.getByText(/Your subscription ends on/))
      .toBeVisible();
    await expect
      .element(page.getByText(/still being charged/))
      .not.toBeInTheDocument();

    await refetchWith(billing({ status: 'active', activeBackups: 2 }));

    await expect
      .element(page.getByText(/still being charged/))
      .not.toBeInTheDocument();
  });

  it('tells a family member who pays, and offers no subscription', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({ payer: { name: 'Ada', backupsAllowed: true } }),
      }),
    });

    await expect
      .element(page.getByText(/pays for your storage/))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole('link', { name: 'Go to Family' }))
      .toHaveAttribute('href', '/dashboard/family');
    await expect
      .element(page.getByRole('button', { name: 'Continue to payment' }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText(/we paused your backups and restores/))
      .not.toBeInTheDocument();
  });

  it('tells a family member that only the owner can resume their backups', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          payer: { name: 'Ada', backupsAllowed: false },
          status: 'inactive',
          inactiveReason: 'payment_failed',
        }),
      }),
    });

    await expect
      .element(page.getByText(/Ask .* to fix billing for your family/))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole('button', { name: 'Manage subscription' }))
      .not.toBeInTheDocument();
  });

  it('lets a family member cancel their own subscription without leaving Backups', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          payer: { name: 'Ada', backupsAllowed: true },
          status: 'active',
          currentPeriodEnd: '2026-12-31T12:00:00Z',
        }),
      }),
    });

    await expect
      .element(page.getByRole('button', { name: 'Manage subscription' }))
      .toBeInTheDocument();
    await page.getByRole('button', { name: 'Cancel subscription' }).click();
    const dialog = page.getByRole('dialog');
    await expect
      .element(
        dialog.getByText(
          'To avoid extra charges, stop and delete your backups.',
        ),
      )
      .toBeInTheDocument();
    expect(cancelBillingSubscription).not.toHaveBeenCalled();
    getBilling.mockResolvedValue(
      billing({
        payer: { name: 'Ada', backupsAllowed: true },
        status: 'active',
        currentPeriodEnd: '2026-12-31T12:00:00Z',
        cancelAt: '2026-12-31T12:00:00Z',
      }),
    );
    await expect
      .element(dialog.getByText('Close', { exact: true }))
      .toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel subscription' }).click();
    await vi.waitFor(() => {
      expect(cancelBillingSubscription).toHaveBeenCalledOnce();
    });

    await expect
      .element(page.getByRole('button', { name: 'Keep subscription' }))
      .toBeVisible();
  });

  it('shows billing dates in UTC, and says so', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          status: 'active',
          currentPeriodStart: '2026-06-30T23:30:00Z',
          currentPeriodEnd: '2026-07-31T23:30:00Z',
          cancelAt: '2026-07-31T23:30:00Z',
        }),
      }),
    });

    await expect.element(page.getByText(/30.* to .*31.*\(UTC\)/)).toBeVisible();
    await expect
      .element(page.getByText(/Your subscription ends on .*31.*\(UTC\)\./))
      .toBeVisible();
  });

  it('shows the end date and keeps the portal available after cancellation', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          required: true,
          status: 'active',
          currentPeriodEnd: '2026-12-31T12:00:00Z',
          cancelAt: '2026-12-31T12:00:00Z',
        }),
      }),
    });

    await expect
      .element(page.getByText(/Your subscription ends on/))
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          'Backups and restores stop when your subscription ends.',
        ),
      )
      .toBeVisible();
    await expect
      .element(page.getByRole('button', { name: 'Manage subscription' }))
      .toBeVisible();
    await expect
      .element(page.getByRole('button', { name: 'Cancel subscription' }))
      .not.toBeInTheDocument();
    getBilling.mockResolvedValue(
      billing({
        required: true,
        status: 'active',
        currentPeriodEnd: '2026-12-31T12:00:00Z',
      }),
    );
    await page.getByRole('button', { name: 'Keep subscription' }).click();
    await vi.waitFor(() => {
      expect(resumeBillingSubscription).toHaveBeenCalledOnce();
    });

    await expect
      .element(page.getByRole('button', { name: 'Cancel subscription' }))
      .toBeVisible();
  });

  it('explains that backups and restores are paused after a failed payment, and offers the fix', async () => {
    await render(BillingPage, {
      data: data({
        billing: billing({
          status: 'inactive',
          inactiveReason: 'payment_failed',
          paymentFailedAt: '2026-11-01T00:00:00.000Z',
        }),
      }),
    });

    await expect
      .element(page.getByText(/we paused your backups and restores/))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole('button', { name: 'Manage subscription' }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole('button', { name: 'Continue to payment' }))
      .not.toBeInTheDocument();
  });
});
