import { Injectable } from '@nestjs/common';
import { PRICE_UNIT, STRIPE_MAX_EVENT_AGE_DAYS } from 'src/constants.js';
import { env } from 'src/env.js';
import {
  BillingProviderRepository,
  ForeignCheckoutError,
  InvalidProviderEventError,
  PaymentDeclinedError,
  ProviderCard,
  ProviderCardSetup,
  ProviderCheckout,
  ProviderCheckoutRequest,
  ProviderCurrentPrice,
  ProviderCustomerRequest,
  ProviderCustomerSubscription,
  ProviderEvent,
  ProviderInvoice,
  ProviderPaymentFailure,
  ProviderPaymentForm,
  ProviderPaymentMethodRequest,
  ProviderPaymentMethodResult,
  ProviderPaymentMethodTarget,
  ProviderPaymentRequest,
  ProviderPaymentResult,
  ProviderPrice,
  ProviderSubscription,
  ProviderUsageReport,
} from 'src/repositories/billingProvider.repository.js';
import { BillingProviderName, BillingRoute } from 'src/schema/enum.js';
import {
  checkoutSessionParams,
  createIdempotencyKey,
  customerSubscriptionStates,
  declineReason,
  ensureConfirmationToken,
  fromUnix,
  idOf,
  isForProduct,
  isNotFound,
  metadataSubOf,
  subjectOf,
  subscriptionStatus,
  toBillingStatus,
} from 'src/utils/stripe.js';
import { pricePerMegabyteMonth, toMegabyteMonths, toTerabyteMonths } from 'src/utils/usageMath.js';
import Stripe from 'stripe';

@Injectable()
export class BillingProviderStripeRepository extends BillingProviderRepository {
  readonly name = BillingProviderName.Stripe;
  readonly usageLimits = { maxEventAgeDays: STRIPE_MAX_EVENT_AGE_DAYS };
  private client?: Stripe;
  private meterPromise?: Promise<{ id: string; eventName: string }>;
  private configuredPricePromise?: Promise<Stripe.Price>;

  isEnabled(): boolean {
    return env.STRIPE_SECRET_KEY !== '';
  }

  async hasImportPayment(customerId: string, subscriptionId: string) {
    const subscription = await this.stripe.subscriptions.retrieve(subscriptionId, {
      expand: ['default_payment_method', 'customer.invoice_settings.default_payment_method'],
    });
    const customer = subscription.customer;
    if (
      subscription.status !== 'active' ||
      typeof customer === 'string' ||
      customer.deleted ||
      customer.id !== customerId
    ) {
      return false;
    }
    const method = subscription.default_payment_method ?? customer.invoice_settings.default_payment_method;
    if (!method || typeof method === 'string' || idOf(method.customer) !== customerId || !method.card) {
      return false;
    }
    return Date.UTC(method.card.exp_year, method.card.exp_month, 1) > Date.now();
  }

  async findOrCreateCustomer({ sub, email }: ProviderCustomerRequest): Promise<string> {
    const query = `metadata['sub']:'${sub.replaceAll('\\', '\\\\').replaceAll("'", String.raw`\'`)}'`;
    const found = await this.stripe.customers.search({ query, limit: 10 });
    let [customer] = found.data.toSorted((a, b) => a.created - b.created);

    if (!customer) {
      customer = await this.stripe.customers.create(
        { email, metadata: { sub } },
        { idempotencyKey: createIdempotencyKey('customer', sub) },
      );
    }

    return customer.id;
  }

  async startCheckout(request: ProviderCheckoutRequest): Promise<ProviderCheckout> {
    const session = await this.stripe.checkout.sessions.create(checkoutSessionParams(request, env.STRIPE_PRICE_ID));

    if (!session.url) {
      throw new Error(`Stripe checkout session ${session.id} has no URL`);
    }

    return { id: session.id, url: session.url, expiresAt: fromUnix(session.expires_at) };
  }

  async closeCheckout(checkoutId: string): Promise<void> {
    try {
      await this.stripe.checkout.sessions.expire(checkoutId);
    } catch (error) {
      const isClosed = error instanceof Stripe.errors.StripeError && error.statusCode === 400;

      if (!isClosed && !isNotFound(error)) {
        throw error;
      }
    }
  }

  async startPayment(providerCustomerId: string): Promise<ProviderPaymentForm> {
    const session = await this.stripe.customerSessions.create({
      customer: providerCustomerId,
      components: {
        payment_element: {
          enabled: true,
          features: {
            payment_method_save: 'enabled',
            payment_method_save_usage: 'off_session',
            payment_method_redisplay: 'enabled',
          },
        },
      },
    });

    return { publishableKey: env.STRIPE_PUBLISHABLE_KEY, customerSessionClientSecret: session.client_secret };
  }

  async listSubscriptions(providerCustomerId: string): Promise<ProviderCustomerSubscription[]> {
    const productId = await this.getProductId();
    const subscriptions = await this.stripe.subscriptions.list({
      customer: providerCustomerId,
      status: 'all',
      limit: 100,
    });

    return subscriptions.data.flatMap((subscription) => {
      const state = customerSubscriptionStates[subscriptionStatus(subscription)];

      if (!state || !isForProduct(subscription, productId)) {
        return [];
      }

      return [
        {
          providerSubscriptionId: subscription.id,
          state,
          createdAt: fromUnix(subscription.created),
          confirmationToken: subscription.metadata.confirmation_token || null,
          billingCountry: subscription.metadata.billing_country || null,
        },
      ];
    });
  }

  async readCard(confirmationToken: string): Promise<ProviderCard> {
    ensureConfirmationToken(confirmationToken);
    let token;

    try {
      token = await this.stripe.confirmationTokens.retrieve(confirmationToken);
    } catch (error) {
      if (isNotFound(error)) {
        throw new ForeignCheckoutError(`Confirmation token ${confirmationToken} does not exist`);
      }

      throw error;
    }

    const address = token.payment_method_preview?.billing_details.address;

    return {
      billingCountry: address?.country || null,
      billingPostcode: address?.postal_code ?? null,
      cardCountry: token.payment_method_preview?.card?.country ?? null,
    };
  }

  async pay({ providerCustomerId, sub, billingCountry, confirmationToken }: ProviderPaymentRequest) {
    ensureConfirmationToken(confirmationToken);
    const subscription = await this.stripe.subscriptions.create(
      {
        customer: providerCustomerId,
        items: [{ price: env.STRIPE_PRICE_ID }],
        payment_behavior: 'default_incomplete',
        payment_settings: { save_default_payment_method: 'on_subscription', payment_method_types: ['card'] },
        metadata: { sub, billing_country: billingCountry, confirmation_token: confirmationToken },
        expand: ['pending_setup_intent'],
      },
      { idempotencyKey: createIdempotencyKey('pay', confirmationToken) },
    );
    const setupIntent = subscription.pending_setup_intent as Stripe.SetupIntent | null;

    if (!setupIntent) {
      throw new Error(`Stripe subscription ${subscription.id} has no card to confirm`);
    }

    let confirmed;

    try {
      confirmed = await this.stripe.setupIntents.confirm(
        setupIntent.id,
        { confirmation_token: confirmationToken },
        { idempotencyKey: createIdempotencyKey('confirm', confirmationToken) },
      );
    } catch (error) {
      if (error instanceof Stripe.errors.StripeError && (error.statusCode ?? 500) < 500) {
        await this.cancelNow(subscription.id);
        throw error.type === 'StripeCardError' ? new PaymentDeclinedError(declineReason(error)) : error;
      }

      throw error;
    }

    return this.settle(subscription.id, confirmed);
  }

  async finishPayment(providerSubscriptionId: string): Promise<ProviderPaymentResult> {
    let subscription;

    try {
      subscription = await this.stripe.subscriptions.retrieve(providerSubscriptionId, {
        expand: ['pending_setup_intent'],
      });
    } catch (error) {
      if (isNotFound(error)) {
        throw new ForeignCheckoutError(`Subscription ${providerSubscriptionId} does not exist`);
      }

      throw error;
    }

    const setupIntent = subscription.pending_setup_intent as Stripe.SetupIntent | null;

    return setupIntent
      ? this.settle(subscription.id, setupIntent)
      : { status: 'active', providerSubscriptionId: subscription.id };
  }

  async createManagementUrl(providerCustomerId: string, returnUrl: string): Promise<string> {
    const session = await this.stripe.billingPortal.sessions.create({
      customer: providerCustomerId,
      return_url: returnUrl,
    });

    return session.url;
  }

  async replacePaymentMethod({
    confirmationToken,
    ...target
  }: ProviderPaymentMethodRequest): Promise<ProviderPaymentMethodResult> {
    let setupIntent;

    try {
      setupIntent = await this.stripe.setupIntents.create(
        {
          customer: target.providerCustomerId,
          confirm: true,
          confirmation_token: confirmationToken,
          allowed_payment_method_types: ['card'],
          usage: 'off_session',
          metadata: { subscription: target.providerSubscriptionId },
        },
        { idempotencyKey: createIdempotencyKey('replace', confirmationToken) },
      );
    } catch (error) {
      throw error instanceof Stripe.errors.StripeCardError ? new PaymentDeclinedError(declineReason(error)) : error;
    }

    return this.usePaymentMethod(setupIntent, target);
  }

  async getCardSetup(setupIntentId: string): Promise<ProviderCardSetup | null> {
    let setupIntent;

    try {
      setupIntent = await this.stripe.setupIntents.retrieve(setupIntentId);
    } catch (error) {
      if (isNotFound(error)) {
        return null;
      }

      throw error;
    }

    return {
      providerCustomerId: idOf(setupIntent.customer),
      providerSubscriptionId: setupIntent.metadata?.subscription || null,
    };
  }

  async finishPaymentMethod(
    setupIntentId: string,
    target: ProviderPaymentMethodTarget,
  ): Promise<ProviderPaymentMethodResult> {
    let setupIntent;

    try {
      setupIntent = await this.stripe.setupIntents.retrieve(setupIntentId);
    } catch (error) {
      throw isNotFound(error) ? new ForeignCheckoutError(`Card setup ${setupIntentId} does not exist`) : error;
    }

    return this.usePaymentMethod(setupIntent, target);
  }

  async payOpenInvoices(providerSubscriptionId: string): Promise<void> {
    for await (const invoice of this.stripe.invoices.list({ subscription: providerSubscriptionId, status: 'open' })) {
      try {
        await this.stripe.invoices.pay(invoice.id);
      } catch (error) {
        throw error instanceof Stripe.errors.StripeCardError ? new PaymentDeclinedError(declineReason(error)) : error;
      }
    }
  }

  async getPrice(providerPriceId: string): Promise<ProviderPrice> {
    const price = await this.retrievePrice(providerPriceId);
    const unitAmount = Number(price.unit_amount_decimal ?? price.unit_amount ?? 0);

    return {
      unitAmountDecimal: pricePerMegabyteMonth(unitAmount),
      currency: price.currency,
    };
  }

  async getCurrentPrice(providerPriceId = env.STRIPE_PRICE_ID): Promise<ProviderCurrentPrice> {
    const price = await this.retrievePrice(providerPriceId);

    return {
      perTerabyteMonth: String(price.unit_amount_decimal ?? price.unit_amount ?? 0),
      currency: price.currency,
    };
  }

  async reportUsage({ providerCustomerId, key, megabyteMonths, timestamp }: ProviderUsageReport): Promise<void> {
    const meter = await this.getMeter();

    try {
      await this.stripe.billing.meterEvents.create({
        event_name: meter.eventName,
        identifier: key,
        timestamp: Math.floor(timestamp.getTime() / 1000),
        payload: { stripe_customer_id: providerCustomerId, value: toTerabyteMonths(megabyteMonths) },
      });
    } catch (error) {
      const eventAlreadyReported =
        error instanceof Error && error.message.includes('An event already exists with identifier');

      if (eventAlreadyReported) {
        return;
      }

      throw error;
    }
  }

  async getSubscription(providerSubscriptionId: string): Promise<ProviderSubscription | null> {
    const productId = await this.getProductId();
    let subscription;

    try {
      subscription = await this.stripe.subscriptions.retrieve(providerSubscriptionId, { expand: ['customer'] });
    } catch (error) {
      if (isNotFound(error)) {
        return null;
      }

      throw error;
    }

    if (!isForProduct(subscription, productId)) {
      return null;
    }

    const customer = subscription.customer as Stripe.Customer;
    const [item] = subscription.items.data;
    const currentPeriodEnd = fromUnix(item.current_period_end);
    const billingCountry = subscription.metadata.billing_country || null;

    return {
      providerSubscriptionId: subscription.id,
      providerPriceId: item.price.id,
      providerCustomerId: customer.id,
      sub: metadataSubOf(subscription),
      route: billingCountry ? BillingRoute.SelfManaged : BillingRoute.ProviderMerchant,
      ...toBillingStatus(subscriptionStatus(subscription)),
      currency: subscription.currency,
      startedAt: fromUnix(subscription.start_date),
      currentPeriodStart: fromUnix(item.current_period_start),
      currentPeriodEnd,
      cancelAt: subscription.cancel_at
        ? fromUnix(subscription.cancel_at)
        : subscription.cancel_at_period_end
          ? currentPeriodEnd
          : null,
      endedAt: subscription.ended_at ? fromUnix(subscription.ended_at) : null,
      billingCountry,
    };
  }

  async getInvoice(providerInvoiceId: string): Promise<ProviderInvoice> {
    const invoice = await this.stripe.invoices.retrieve(providerInvoiceId);

    return this.toProviderInvoice(invoice);
  }

  async getRecentInvoices(providerSubscriptionId: string, since: Date): Promise<ProviderInvoice[]> {
    const invoices: ProviderInvoice[] = [];

    for await (const invoice of this.stripe.invoices.list({
      subscription: providerSubscriptionId,
      created: { gte: Math.floor(since.getTime() / 1000) },
      limit: 100,
    })) {
      invoices.push(this.toProviderInvoice(invoice));
    }

    return invoices;
  }

  async getPaymentFailure(providerSubscriptionId: string): Promise<ProviderPaymentFailure | null> {
    const {
      data: [invoice],
    } = await this.stripe.invoices.list({ subscription: providerSubscriptionId, status: 'open', limit: 1 });

    if (!invoice) {
      return null;
    }

    const {
      data: [payment],
    } = await this.stripe.invoicePayments.list({
      invoice: invoice.id,
      limit: 1,
      expand: ['data.payment.payment_intent'],
    });
    const paymentIntent = payment?.payment.payment_intent;
    const intent = typeof paymentIntent === 'object' ? paymentIntent : undefined;
    const error = intent?.last_payment_error;
    const card = error?.payment_method?.card;

    return {
      amountDue: invoice.amount_remaining,
      currency: invoice.currency,
      paymentUrl: invoice.hosted_invoice_url ?? null,
      card: card ? { brand: card.brand, last4: card.last4 } : null,
      reason: error?.message ?? null,
      needsAuthentication: intent?.status === 'requires_action' || error?.code === 'authentication_required',
    };
  }

  async cancel(providerSubscriptionId: string): Promise<void> {
    await this.stripe.subscriptions.update(providerSubscriptionId, { cancel_at_period_end: true });
  }

  async cancelNow(providerSubscriptionId: string): Promise<void> {
    await this.stripe.subscriptions.cancel(providerSubscriptionId);
  }

  async cancelNowAndInvoice(providerSubscriptionId: string): Promise<void> {
    await this.stripe.subscriptions.cancel(providerSubscriptionId, { invoice_now: true });
  }

  async reactivate(providerSubscriptionId: string): Promise<void> {
    await this.stripe.subscriptions.update(providerSubscriptionId, { cancel_at_period_end: false });
  }

  async resendStatement(providerInvoiceId: string): Promise<void> {
    await this.stripe.invoices.sendInvoice(providerInvoiceId);
  }

  getCustomerDashboardUrl(providerCustomerId: string): string {
    const mode = /^(sk|rk)_test_/.test(env.STRIPE_SECRET_KEY) ? 'test/' : '';

    return `https://dashboard.stripe.com/${mode}customers/${encodeURIComponent(providerCustomerId)}`;
  }

  parseEvent(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): ProviderEvent {
    const header = headers['stripe-signature'];

    if (typeof header !== 'string') {
      throw new InvalidProviderEventError('Missing Stripe-Signature header');
    }

    let event: Stripe.Event;

    try {
      event = this.stripe.webhooks.constructEvent(rawBody, header, env.STRIPE_WEBHOOK_SECRET);
    } catch (error) {
      throw new InvalidProviderEventError(error instanceof Error ? error.message : 'Invalid Stripe event');
    }

    return { id: event.id, type: event.type, occurredAt: fromUnix(event.created), ...subjectOf(event) };
  }

  private async usePaymentMethod(
    setupIntent: Stripe.SetupIntent,
    { providerCustomerId, providerSubscriptionId }: ProviderPaymentMethodTarget,
  ): Promise<ProviderPaymentMethodResult> {
    if (setupIntent.status === 'requires_action' && setupIntent.client_secret) {
      return { status: 'requires_action', setupIntentId: setupIntent.id, clientSecret: setupIntent.client_secret };
    }

    const paymentMethodId = idOf(setupIntent.payment_method);

    if (setupIntent.status !== 'succeeded' || !paymentMethodId) {
      throw new PaymentDeclinedError(
        setupIntent.last_setup_error?.message || 'The card was not accepted. Try another card.',
      );
    }

    await this.stripe.customers.update(providerCustomerId, {
      invoice_settings: { default_payment_method: paymentMethodId },
    });
    await this.stripe.subscriptions.update(providerSubscriptionId, { default_payment_method: paymentMethodId });
    return { status: 'replaced', setupIntentId: setupIntent.id };
  }

  private async settle(
    providerSubscriptionId: string,
    setupIntent: Stripe.SetupIntent,
  ): Promise<ProviderPaymentResult> {
    if (setupIntent.status === 'requires_action') {
      if (!setupIntent.client_secret) {
        throw new Error(`Stripe setup intent ${setupIntent.id} needs an action but has no client secret`);
      }

      return { status: 'requires_action', providerSubscriptionId, clientSecret: setupIntent.client_secret };
    }

    if (setupIntent.status !== 'succeeded' && setupIntent.status !== 'processing') {
      await this.cancelNow(providerSubscriptionId);
      throw new PaymentDeclinedError(
        setupIntent.last_setup_error?.message || 'The card was not accepted. Try another card.',
      );
    }

    return { status: 'active', providerSubscriptionId };
  }

  private get stripe() {
    this.client ??= new Stripe(env.STRIPE_SECRET_KEY, { httpClient: Stripe.createFetchHttpClient() });
    return this.client;
  }

  private async retrievePrice(providerPriceId: string) {
    const price = await this.stripe.prices.retrieve(providerPriceId, { expand: ['product'] });
    const product = price.product as Stripe.Product;

    if (product.unit_label !== PRICE_UNIT) {
      throw new Error(`Stripe price ${providerPriceId} is not per ${PRICE_UNIT}`);
    }

    return price;
  }

  private getConfiguredPrice() {
    this.configuredPricePromise ??= this.retrievePrice(env.STRIPE_PRICE_ID).catch((error: unknown) => {
      this.configuredPricePromise = undefined;
      throw error;
    });

    return this.configuredPricePromise;
  }

  private async getProductId() {
    const price = await this.getConfiguredPrice();

    return (price.product as Stripe.Product).id;
  }

  private getMeter() {
    this.meterPromise ??= (async () => {
      const price = await this.getConfiguredPrice();
      const meterId = price.recurring?.meter;

      if (!meterId) {
        throw new Error(`Stripe price ${env.STRIPE_PRICE_ID} is not metered`);
      }

      const meter = await this.stripe.billing.meters.retrieve(meterId);

      if (meter.default_aggregation.formula !== 'last') {
        throw new Error(
          `Stripe meter ${meter.id} aggregates with "${meter.default_aggregation.formula}"; usage reports need "last"`,
        );
      }

      return { id: meter.id, eventName: meter.event_name };
    })().catch((error: unknown) => {
      this.meterPromise = undefined;
      throw error;
    });

    return this.meterPromise;
  }

  private toProviderInvoice(invoice: Stripe.Invoice): ProviderInvoice {
    const meteredLine = invoice.lines.data.find((line) => line.parent?.type === 'subscription_item_details');

    return {
      providerInvoiceId: invoice.id,
      providerSubscriptionId: invoice.parent?.subscription_details?.subscription?.toString() ?? null,
      status: invoice.status ?? 'draft',
      periodStart: fromUnix(meteredLine?.period.start ?? invoice.period_start),
      periodEnd: fromUnix(meteredLine?.period.end ?? invoice.period_end),
      megabyteMonths: toMegabyteMonths(meteredLine?.quantity_decimal ?? meteredLine?.quantity ?? 0),
      subtotal: invoice.subtotal,
      tax: (invoice.total_taxes ?? []).reduce((sum, tax) => sum + tax.amount, 0),
      total: invoice.total,
      currency: invoice.currency,
      documentUrl: invoice.invoice_pdf ?? null,
      paidAt: invoice.status_transitions.paid_at ? fromUnix(invoice.status_transitions.paid_at) : null,
    };
  }
}
