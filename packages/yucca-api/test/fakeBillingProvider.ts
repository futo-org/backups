import { MB_PER_TB } from 'src/constants.js';
import {
  BillingProviderRepository,
  ForeignCheckoutError,
  InvalidProviderEventError,
  PaymentDeclinedError,
  ProviderCard,
  ProviderCheckout,
  ProviderCheckoutRequest,
  ProviderCurrentPrice,
  ProviderCustomerRequest,
  ProviderCustomerSubscription,
  ProviderEvent,
  ProviderInvoice,
  ProviderPaymentFailure,
  ProviderPaymentMethodRequest,
  ProviderPaymentMethodTarget,
  ProviderPaymentRequest,
  ProviderPaymentResult,
  ProviderPrice,
  ProviderSubscription,
  ProviderUsageReport,
} from 'src/repositories/billingProvider.repository.js';
import { BillingInactiveReason, BillingProviderName, BillingRoute, BillingStatus } from 'src/schema/enum.js';

const DEDUP_WINDOW_MS = 86_400_000;

type FakeMeterEvent = ProviderUsageReport & { receivedAt: Date };

export class FakeBillingProvider extends BillingProviderRepository {
  hasImportPayment() {
    return Promise.resolve(true);
  }
  readonly name = BillingProviderName.Fake;
  readonly usageLimits = { maxEventAgeDays: 35 };

  customers = new Map<string, string>();
  checkouts: ProviderCheckoutRequest[] = [];
  sessions = new Map<
    string,
    ProviderCheckout & { sub: string; status: 'open' | 'complete' | 'expired'; subscriptionId: string | null }
  >();
  confirmationTokens = new Map<
    string,
    {
      country: string | null;
      postcode?: string;
      cardCountry?: string;
      outcome: 'succeeded' | 'requires_action' | 'declined';
    }
  >();
  pendingActions = new Set<string>();
  subscriptions = new Map<string, ProviderSubscription>();
  invoices = new Map<string, ProviderInvoice>();
  paymentFailures = new Map<string, ProviderPaymentFailure>();
  prices = new Map([['price_1', '0.0006']]);
  currentPrice: ProviderCurrentPrice = { perTerabyteMonth: '600', currency: 'usd' };
  meterEvents: FakeMeterEvent[] = [];
  resentStatements: string[] = [];
  subscriptionReads = 0;
  declineInvoices = false;
  cardSetups = new Map<string, ProviderPaymentMethodTarget>();
  failUsageReports = false;
  failCurrentPrice = false;
  loseUsageReportResponses = false;
  enabled = true;
  now?: Date;
  private heldRead?: { readsToSkip: number; markStarted: () => void; released: Promise<void> };

  private clock() {
    return this.now ?? new Date();
  }

  holdNextRead(readsToSkip = 0) {
    let markStarted!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    this.heldRead = { readsToSkip, markStarted, released };
    return { started, release };
  }

  isEnabled() {
    return this.enabled;
  }

  findOrCreateCustomer({ sub }: ProviderCustomerRequest) {
    const id = this.customers.get(sub) ?? `cus_${this.customers.size + 1}`;
    this.customers.set(sub, id);
    return Promise.resolve(id);
  }

  startCheckout(request: ProviderCheckoutRequest) {
    this.checkouts.push(request);
    const id = `cs_${this.checkouts.length}`;
    const session = {
      id,
      url: `https://checkout.example/${this.checkouts.length}`,
      expiresAt: new Date(this.clock().getTime() + 86_400_000),
      sub: request.sub,
      status: 'open' as const,
      subscriptionId: null as string | null,
    };

    this.sessions.set(id, session);
    return Promise.resolve(session);
  }

  closeCheckout(checkoutId: string) {
    const session = this.sessions.get(checkoutId);

    if (session?.status === 'open') {
      this.sessions.set(checkoutId, { ...session, status: 'expired' });
    }

    return Promise.resolve();
  }

  startPayment(providerCustomerId: string) {
    return Promise.resolve({
      publishableKey: 'pk_test_fake',
      customerSessionClientSecret: `cuss_${providerCustomerId}`,
    });
  }

  listSubscriptions(providerCustomerId: string) {
    const open = [...this.subscriptions.values()].filter(
      (subscription) => subscription.providerCustomerId === providerCustomerId && subscription.endedAt === null,
    );

    return Promise.resolve(
      open.map((subscription): ProviderCustomerSubscription => ({
        providerSubscriptionId: subscription.providerSubscriptionId,
        state: this.pendingActions.has(subscription.providerSubscriptionId) ? 'incomplete' : 'entitling',
        createdAt: subscription.startedAt,
        confirmationToken: null,
        billingCountry: subscription.billingCountry,
      })),
    );
  }

  readCard(confirmationToken: string) {
    const token = this.confirmationTokens.get(confirmationToken);

    if (!token) {
      return Promise.reject(new ForeignCheckoutError(`Confirmation token ${confirmationToken} does not exist`));
    }

    return Promise.resolve<ProviderCard>({
      billingCountry: token.country,
      billingPostcode: token.postcode ?? null,
      cardCountry: token.cardCountry ?? null,
    });
  }

  async pay({ providerCustomerId, sub, billingCountry, confirmationToken }: ProviderPaymentRequest) {
    const token = this.confirmationTokens.get(confirmationToken);

    if (!token) {
      throw new ForeignCheckoutError(`Confirmation token ${confirmationToken} does not exist`);
    }

    const now = this.clock();
    const providerSubscriptionId = `sub_paid_${this.subscriptions.size + 1}`;
    this.subscriptions.set(providerSubscriptionId, {
      providerSubscriptionId,
      providerPriceId: 'price_1',
      providerCustomerId,
      sub,
      route: BillingRoute.SelfManaged,
      status: BillingStatus.Active,
      inactiveReason: null,
      paymentFailing: false,
      currency: 'usd',
      startedAt: now,
      currentPeriodStart: now,
      currentPeriodEnd: new Date(now.getTime() + 30 * 86_400_000),
      cancelAt: null,
      endedAt: null,
      billingCountry,
    });

    if (token.outcome === 'declined') {
      await this.cancelNow(providerSubscriptionId);
      throw new PaymentDeclinedError('Your card was declined.');
    }

    if (token.outcome === 'requires_action') {
      this.pendingActions.add(providerSubscriptionId);
      return {
        status: 'requires_action',
        providerSubscriptionId,
        clientSecret: `seti_${providerSubscriptionId}_secret`,
      } as const;
    }

    return { status: 'active', providerSubscriptionId } as const;
  }

  finishPayment(providerSubscriptionId: string): Promise<ProviderPaymentResult> {
    if (!this.subscriptions.has(providerSubscriptionId)) {
      return Promise.reject(new ForeignCheckoutError(`Subscription ${providerSubscriptionId} does not exist`));
    }

    if (this.pendingActions.has(providerSubscriptionId)) {
      return Promise.resolve({
        status: 'requires_action',
        providerSubscriptionId,
        clientSecret: `seti_${providerSubscriptionId}_secret`,
      } as const);
    }

    return Promise.resolve({ status: 'active', providerSubscriptionId } as const);
  }

  completeBankCheck(providerSubscriptionId: string) {
    this.pendingActions.delete(providerSubscriptionId);
  }

  createManagementUrl(providerCustomerId: string, returnUrl: string) {
    return Promise.resolve(
      `https://manage.example/${providerCustomerId}?${new URLSearchParams({ updatedReturnUrl: returnUrl })}`,
    );
  }

  replacePaymentMethod({ confirmationToken, ...target }: ProviderPaymentMethodRequest) {
    const token = this.confirmationTokens.get(confirmationToken);

    if (!token) {
      return Promise.reject(new ForeignCheckoutError(`Confirmation token ${confirmationToken} does not exist`));
    }

    if (token.outcome === 'declined') {
      return Promise.reject(new PaymentDeclinedError('Your card was declined.'));
    }

    const setupIntentId = `seti_${confirmationToken}`;

    if (token.outcome === 'requires_action') {
      this.cardSetups.set(setupIntentId, target);
      return Promise.resolve({
        status: 'requires_action' as const,
        setupIntentId,
        clientSecret: `${setupIntentId}_secret`,
      });
    }

    this.declineInvoices = false;
    return Promise.resolve({ status: 'replaced' as const, setupIntentId });
  }

  getCardSetup(setupIntentId: string) {
    return Promise.resolve(this.cardSetups.get(setupIntentId) ?? null);
  }

  finishPaymentMethod(setupIntentId: string) {
    if (!this.cardSetups.has(setupIntentId)) {
      return Promise.reject(new ForeignCheckoutError(`Card setup ${setupIntentId} does not exist`));
    }

    this.declineInvoices = false;
    return Promise.resolve({ status: 'replaced' as const, setupIntentId });
  }

  payOpenInvoices(providerSubscriptionId: string) {
    if (this.declineInvoices) {
      return Promise.reject(new PaymentDeclinedError('Your card has expired.'));
    }

    const open = [...this.invoices.values()].filter(
      (invoice) => invoice.providerSubscriptionId === providerSubscriptionId && invoice.status === 'open',
    );

    for (const invoice of open) {
      invoice.status = 'paid';
    }

    if (open.length > 0) {
      Object.assign(this.subscriptions.get(providerSubscriptionId)!, {
        status: BillingStatus.Active,
        inactiveReason: null,
        paymentFailing: false,
      });
    }

    return Promise.resolve();
  }

  getPrice(providerPriceId: string): Promise<ProviderPrice> {
    const unitAmountDecimal = this.prices.get(providerPriceId);

    return unitAmountDecimal
      ? Promise.resolve({ unitAmountDecimal, currency: 'usd' })
      : Promise.reject(new Error(`No such price ${providerPriceId}`));
  }

  getCurrentPrice(providerPriceId?: string) {
    if (this.failCurrentPrice) {
      return Promise.reject(new Error('provider unavailable'));
    }

    if (!providerPriceId) {
      return Promise.resolve(this.currentPrice);
    }

    const unitAmountDecimal = this.prices.get(providerPriceId);

    return unitAmountDecimal
      ? Promise.resolve({ perTerabyteMonth: String(Number(unitAmountDecimal) * MB_PER_TB), currency: 'usd' })
      : Promise.reject(new Error(`No such price ${providerPriceId}`));
  }

  reportUsage(report: ProviderUsageReport) {
    if (this.failUsageReports) {
      return Promise.reject(new Error('provider unavailable'));
    }

    const receivedAt = this.clock();
    const isDuplicate = this.meterEvents.some(
      (event) => event.key === report.key && receivedAt.getTime() - event.receivedAt.getTime() < DEDUP_WINDOW_MS,
    );

    if (!isDuplicate) {
      this.meterEvents.push({ ...report, receivedAt });
    }

    return this.loseUsageReportResponses ? Promise.reject(new Error('connection reset')) : Promise.resolve();
  }

  getUsageTotal(providerCustomerId: string, from: Date, until: Date) {
    const [latest] = this.meterEvents
      .filter((report) => report.providerCustomerId === providerCustomerId)
      .filter((report) => report.timestamp >= from && report.timestamp < until)
      .toSorted((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

    return Promise.resolve(latest?.megabyteMonths ?? 0);
  }

  async getSubscription(providerSubscriptionId: string) {
    this.subscriptionReads++;
    const subscription = this.subscriptions.get(providerSubscriptionId);

    if (!subscription) {
      return null;
    }

    const snapshot = this.pendingActions.has(providerSubscriptionId)
      ? { ...subscription, status: BillingStatus.New }
      : { ...subscription };
    await this.waitIfHeld();
    return snapshot;
  }

  async getInvoice(providerInvoiceId: string) {
    const invoice = this.invoices.get(providerInvoiceId);

    if (!invoice) {
      throw new Error('No such invoice');
    }

    const snapshot = { ...invoice };
    await this.waitIfHeld();
    return snapshot;
  }

  getRecentInvoices(providerSubscriptionId: string, since: Date) {
    return Promise.resolve(
      [...this.invoices.values()].filter(
        (invoice) => invoice.providerSubscriptionId === providerSubscriptionId && invoice.periodEnd >= since,
      ),
    );
  }

  getPaymentFailure(providerSubscriptionId: string) {
    return Promise.resolve(this.paymentFailures.get(providerSubscriptionId) ?? null);
  }

  cancel(providerSubscriptionId: string) {
    const subscription = this.subscriptions.get(providerSubscriptionId)!;
    subscription.cancelAt = subscription.currentPeriodEnd;
    return Promise.resolve();
  }

  cancelNow(providerSubscriptionId: string) {
    const subscription = this.subscriptions.get(providerSubscriptionId)!;
    subscription.status = BillingStatus.Inactive;
    subscription.inactiveReason = BillingInactiveReason.Cancelled;
    subscription.endedAt = this.clock();
    return Promise.resolve();
  }

  cancelNowAndInvoice(providerSubscriptionId: string) {
    return this.cancelNow(providerSubscriptionId);
  }

  reactivate(providerSubscriptionId: string) {
    const subscription = this.subscriptions.get(providerSubscriptionId)!;
    subscription.cancelAt = null;
    return Promise.resolve();
  }

  resendStatement(providerInvoiceId: string) {
    if (!this.invoices.has(providerInvoiceId)) {
      return Promise.reject(new Error('No such invoice'));
    }

    this.resentStatements.push(providerInvoiceId);
    return Promise.resolve();
  }

  getCustomerDashboardUrl(providerCustomerId: string) {
    return `https://example.test/customers/${encodeURIComponent(providerCustomerId)}`;
  }

  private async waitIfHeld() {
    const hold = this.heldRead;

    if (hold && hold.readsToSkip > 0) {
      hold.readsToSkip--;
      return;
    }

    if (hold) {
      this.heldRead = undefined;
      hold.markStarted();
      await hold.released;
    }
  }

  parseEvent(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): ProviderEvent {
    if (headers['x-fake-signature'] !== 'valid') {
      throw new InvalidProviderEventError('bad fake signature');
    }

    const event = JSON.parse(rawBody.toString('utf8')) as Omit<ProviderEvent, 'occurredAt'> & { occurredAt: string };

    return { ...event, occurredAt: new Date(event.occurredAt) };
  }
}
