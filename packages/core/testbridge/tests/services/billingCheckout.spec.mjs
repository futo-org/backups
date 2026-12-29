import { ServiceUnavailableException } from '@nestjs/common';
import { ForeignCheckoutError, PaymentDeclinedError } from '@oracle/repositories/billingProvider.repository.ts';
import { BillingCheckoutService as Original } from '@oracle/services/api/billingCheckout.service.ts';
import { env } from 'src/env.js';
import { BillingCheckoutService } from 'src/services/api/billingCheckout.service.js';
import { billingRows } from '../../js/billing.mjs';
import { stopDate } from '../../js/clock.mjs';
import { NOW } from '../../js/services.mjs';
import { compareServices, DATES, failing, getter, IDS, immediate, TEXTS, unreliable, userOf } from './harness.mjs';

const MINUTE = 60_000;
const COUNTRIES = ['US', 'FR', 'DE', 'CA', 'GB', 'KP', 'JP', 'AU', 'IN', 'BR'];

const initial = { ...env };
beforeAll(() => stopDate(NOW));
afterAll(() => Object.assign(env, initial));

const status = {
  enabled: true,
  required: false,
  startsAt: null,
  started: true,
  pricePerTerabyteMonth: '700',
  currency: 'usd',
  minimumCharge: 300,
  minimumMegabyteMonths: 0,
  minimumMegabyteMonthsCharge: null,
  gracePeriodDays: 14,
  retentionDays: 30,
  rejoinWaitDays: 30,
  status: 'active',
  route: 'self_managed',
  currentPeriodStart: new Date(NOW),
  currentPeriodEnd: null,
  cancelAt: null,
  inactiveReason: null,
  paymentFailedAt: null,
  estimate: null,
  statements: [],
  activeBackups: 2,
  billableBytes: 12,
  payer: null,
  coveredUntil: null,
  entitlement: null,
  storageCredits: undefined,
  storageAllowance: undefined,
  subscriptionEntitlement: undefined,
};

const ALREADY = 'The account already has an active subscription';
const PENDING = 'A payment for this account is waiting for the bank';
const FOREIGN = 'This checkout does not belong to your account';
const ENDED = 'You have a subscription. Cancel it on the billing page, then join this family once it has ended.';
const UNCONFIRMED = 'We could not confirm your IP address. Reload the page and try again.';
const NO_ACCOUNT = 'Account not found';
const DISABLED = 'Billing is not enabled';

compareServices(
  'BillingCheckoutService',
  Original,
  BillingCheckoutService,
  (random, method) => {
    const { pick, list, next } = random;
    const rows = billingRows(random);
    const auth = userOf(random);
    const userId = auth.id;
    const present = (chance, make) => (next() < chance ? make() : undefined);
    const user = () => ({ id: userId, sub: 'sub-1', name: pick(TEXTS), email: 'ada@futo.org', disabled: false });
    const customer = () => ({
      id: 'customer',
      userId,
      provider: 'stripe',
      providerCustomerId: 'cus_1',
      createdAt: pick(DATES),
      confirmedIp: pick([null, '', '10.0.0.1', '10.0.0.1', '::1']),
      confirmedIpAt: pick([null, new Date(NOW), new Date(NOW - 60 * MINUTE), new Date(NOW - 60 * MINUTE + 1)]),
    });
    const needsOpen = ['replacePaymentMethod', 'finishPaymentMethod', 'retryPayment', 'startPaymentMethod'].includes(
      method,
    );
    const open = {
      status: pick(['active', 'active', 'new']),
      route: pick(['self_managed', 'self_managed', 'self_managed', 'provider_merchant']),
      billingCountry: pick(['US', 'US', 'US', 'FR', null, '']),
      endedAt: null,
      cancelAt: pick([null, new Date(NOW + 864e5)]),
    };
    const subscription = () => (needsOpen || next() < 0.3 ? rows.subscription(open) : rows.subscription());
    const latest = present(needsOpen ? 0.95 : 0.5, subscription);
    const country = pick([...COUNTRIES, 'US', 'US', 'US', 'US', 'US']);
    const [confirmationToken, billingCountry] = ['ctoken_1', next() < 0.75 ? country : pick(['US', 'FR', null, ''])];
    const refused = () =>
      pick([new PaymentDeclinedError('Your card was declined.'), new ForeignCheckoutError(), new Error('unavailable')]);
    const paying = (make) => (next() < 0.8 ? make() : failing(refused()));
    const secretOf = (result) => (result === 'requires_action' ? { clientSecret: 'secret' } : {});
    const paymentOf = (state) => ({ status: state, providerSubscriptionId: 'sub_9', ...secretOf(state) });
    const setupOf = (state) => ({ status: state, setupIntentId: 'seti_1', ...secretOf(state) });
    const providerSubscription = () => ({
      providerSubscriptionId: pick(['sub_1', 'sub_2', 'sub_3']),
      state: pick(['entitling', 'incomplete', 'incomplete', 'incomplete', 'incomplete', 'incomplete']),
      createdAt: new Date(NOW - pick([15, 15, 20, 60, 14.99]) * MINUTE),
      confirmationToken: pick([null, 'ctoken_1', 'ctoken_2']),
      billingCountry: pick([null, '', 'US', 'FR']),
    });
    const checkout = () => ({
      id: pick(IDS),
      billingCustomerId: 'customer',
      provider: 'stripe',
      providerCheckoutId: pick(['cs_1', 'cs_2']),
      route: 'provider_merchant',
      expiresAt: pick(DATES),
      createdAt: pick(DATES),
    });
    const { provider: providerName, ...services } = {
      provider: { name: getter('stripe') },
      billing: {
        ensureEnabled: immediate(next() < 0.04 ? failing(new ServiceUnavailableException(DISABLED)) : undefined),
        getPayerId: next() < 0.93 ? userId : 'payer',
        getStatus: status,
      },
      billingSubscriptions: { syncSubscription: undefined },
      customers: {
        getCustomerByUser: present(needsOpen ? 0.95 : 0.7, customer),
        createCheckout: undefined,
        getOpenCheckouts: list(3, checkout),
        markCheckoutClosed: undefined,
        updateConfirmedIp: { numUpdatedRows: pick([0n, 1n, 1n]) },
        createTaxEvidence: undefined,
        createCustomer: customer(),
      },
      subscriptions: { getLatestSubscription: latest, getLatestSubscriptionByUser: latest },
    };
    const provider = {
      startPayment: { publishableKey: 'pk_1', customerSessionClientSecret: 'secret' },
      startCheckout: { id: 'cs_9', url: 'https://pay.example', expiresAt: pick(DATES) },
      pay: paying(() => paymentOf(pick(['active', 'requires_action']))),
      getSubscription: present(0.9, () => ({
        ...{ providerSubscriptionId: 'sub_9', providerPriceId: 'price_1', providerCustomerId: 'cus_1' },
        ...{ sub: pick(['sub-1', 'sub-1', 'sub-1', 'other', null]), route: 'self_managed', status: 'new' },
        ...{ inactiveReason: null, paymentFailing: false, currency: 'usd', startedAt: pick(DATES) },
        ...{ currentPeriodStart: pick(DATES), currentPeriodEnd: pick(DATES), cancelAt: null, endedAt: null },
        billingCountry: pick(['US', 'US', 'US', null, '']),
      })),
      finishPayment: paying(() => paymentOf(pick(['active', 'requires_action']))),
      createManagementUrl: 'https://portal.example',
      replacePaymentMethod: paying(() => setupOf(pick(['replaced', 'requires_action']))),
      getCardSetup: present(0.95, () => ({
        providerCustomerId: pick(['cus_1', 'cus_1', 'cus_1', 'cus_1', 'cus_2', null]),
        providerSubscriptionId: pick([
          latest?.providerSubscriptionId ?? null,
          latest?.providerSubscriptionId ?? null,
          'sub_7',
        ]),
      })),
      finishPaymentMethod: paying(() => setupOf(pick(['replaced', 'requires_action']))),
      payOpenInvoices: paying(() => undefined),
      listSubscriptions: list(3, providerSubscription),
      cancelNow: undefined,
      closeCheckout: undefined,
      readCard: { billingCountry, billingPostcode: pick([null, '12345']), cardCountry: pick([null, '', 'US', 'FR']) },
      findOrCreateCustomer: 'cus_1',
    };
    const { billing, billingSubscriptions, customers, subscriptions } = services;
    const { dependencies, delays } = unreliable(
      random,
      {
        ...{ billing, billingSubscriptions, customers, subscriptions },
        provider: { ...providerName, ...provider },
        users: { getById: (id) => (id === 'payer' ? { ...user(), id } : present(0.95, user)) },
        database: { withLock: (_lock, _key, work) => work() },
        jwt: {
          verify: immediate(next() < 0.8 ? { sub: userId, aud: 'x' } : failing(new Error('expired'))),
          sign: immediate('a.b-c_d'),
        },
      },
      0.015,
    );
    const requestIp = pick([null, '', '10.0.0.1']);
    const parameters = {
      startCheckout: [auth, { country }],
      pay: [auth, { country, confirmationToken }, requestIp],
      finishPayment: [userId, { subscription: 'sub_9' }],
      closeCheckoutsToJoinFamily: [userId],
      syncCancelledPayments: [list(3, () => pick(['sub_1', 'sub_2']))],
      getCountries: [],
      createManagementUrl: [userId],
      startPaymentMethod: [auth],
      replacePaymentMethod: [auth, confirmationToken, requestIp],
      finishPaymentMethod: [userId, 'seti_1'],
      confirmIp: ['token', requestIp],
      retryPayment: [userId],
    };
    const urls = {
      BILLING_RETURN_URL: pick(['https://futo.example/billing', 'https://futo.example/billing?a=b&payment_method=x#y']),
      WEB_BASE_URL: pick(['http://localhost:5173', 'https://web.example/base/']),
    };
    return { dependencies, delays, prepare: () => Object.assign(env, urls), parameters: parameters[method] };
  },
  {
    constants: ['getCountries'],
    startsAt: NOW,
    reached: {
      startCheckout: [ALREADY, PENDING, NO_ACCOUNT, DISABLED, /cannot take payments from/, /pays for your family's/],
      pay: [
        ...[ALREADY, PENDING, NO_ACCOUNT, DISABLED, UNCONFIRMED, 'Your card was declined.', FOREIGN, 'unavailable'],
        ...[/^Pay for .* through Stripe's page$/, /^Enter the card's billing country/, /^The card's billing address/],
      ],
      finishPayment: [FOREIGN, NO_ACCOUNT, DISABLED, 'Your card was declined.', 'unavailable'],
      closeCheckoutsToJoinFamily: [
        ...[ENDED, /^Your subscription ends on/, DISABLED],
        'Your bank is still checking a payment for your account. Try joining again in 15 minutes.',
      ],
      createManagementUrl: ['Subscribe before managing payment details', DISABLED],
      startPaymentMethod: ['Subscribe before managing payment details', DISABLED],
      replacePaymentMethod: [
        ...['You have no subscription to change the card of here', UNCONFIRMED, 'Your card was declined.', DISABLED],
        ...['Your subscription has no billing country. Contact support.', 'unavailable', /^The card's billing address/],
      ],
      finishPaymentMethod: [FOREIGN, 'You have no subscription to change the card of here', 'unavailable'],
      confirmIp: [
        'This link to confirm your IP address has expired. Reload the page and try again.',
        'Start a checkout before confirming your IP address',
      ],
      retryPayment: ['You have no subscription to pay for', 'Your card was declined.', DISABLED],
    },
  },
);
