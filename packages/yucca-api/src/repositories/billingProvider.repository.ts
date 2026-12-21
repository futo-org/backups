import type { BillingInactiveReason, BillingProviderName, BillingRoute, BillingStatus } from 'src/schema/enum.js';

export type ProviderCustomerRequest = {
  sub: string;
  email: string;
};

export type ProviderCheckoutRequest = {
  providerCustomerId: string;
  sub: string;
  country: string;
  returnUrl: string;
};

export type ProviderCheckout = {
  id: string;
  url: string;
  expiresAt: Date;
};

export type ProviderPaymentForm = {
  publishableKey: string;
  customerSessionClientSecret: string;
};

export type ProviderPaymentRequest = {
  providerCustomerId: string;
  sub: string;
  billingCountry: string;
  confirmationToken: string;
};

export type ProviderPaymentResult =
  | { status: 'active'; providerSubscriptionId: string }
  | { status: 'requires_action'; providerSubscriptionId: string; clientSecret: string };

export type ProviderPaymentMethodTarget = {
  providerCustomerId: string;
  providerSubscriptionId: string;
};

export type ProviderPaymentMethodRequest = ProviderPaymentMethodTarget & {
  confirmationToken: string;
};

export type ProviderCardSetup = {
  providerCustomerId: string | null;
  providerSubscriptionId: string | null;
};

export type ProviderPaymentMethodResult =
  | { status: 'replaced'; setupIntentId: string }
  | { status: 'requires_action'; setupIntentId: string; clientSecret: string };

export type ProviderCustomerSubscription = {
  providerSubscriptionId: string;
  state: 'entitling' | 'incomplete';
  createdAt: Date;
  confirmationToken: string | null;
  billingCountry: string | null;
};

export type ProviderCard = {
  billingCountry: string | null;
  billingPostcode: string | null;
  cardCountry: string | null;
};

export type ProviderPrice = {
  unitAmountDecimal: string;
  currency: string;
};

export type ProviderCurrentPrice = {
  perTerabyteMonth: string;
  currency: string;
};

export type ProviderSubscription = {
  paymentMethodId?: string | null;
  providerSubscriptionId: string;
  providerPriceId: string;
  providerCustomerId: string;
  sub: string | null;
  route: BillingRoute;
  status: BillingStatus;
  inactiveReason: BillingInactiveReason | null;
  paymentFailing: boolean;
  currency: string;
  startedAt: Date;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  cancelAt: Date | null;
  endedAt: Date | null;
  billingCountry: string | null;
};

export type ProviderInvoice = {
  providerInvoiceId: string;
  providerSubscriptionId: string | null;
  status: string;
  periodStart: Date;
  periodEnd: Date;
  megabyteMonths: number;
  subtotal: number;
  tax: number;
  total: number;
  currency: string;
  documentUrl: string | null;
  paidAt: Date | null;
};

export type ProviderPaymentFailure = {
  amountDue: number;
  currency: string;
  paymentUrl: string | null;
  card: { brand: string; last4: string } | null;
  reason: string | null;
  needsAuthentication: boolean;
};

export type ProviderUsageLimits = {
  maxEventAgeDays: number;
};

export type ProviderUsageReport = {
  providerCustomerId: string;
  key: string;
  megabyteMonths: number;
  timestamp: Date;
};

export type ProviderEvent = {
  checkout?: { id: string; customerId: string | null; country: string | null; setupIntentId: string | null };
  id: string;
  type: string;
  occurredAt: Date;
  subscriptionId: string | null;
  invoiceId: string | null;
  problem: string | null;
};

export class InvalidProviderEventError extends Error {}

export class ForeignCheckoutError extends Error {}

export class PaymentDeclinedError extends Error {}

export abstract class BillingProviderRepository {
  abstract readonly name: BillingProviderName;

  abstract readonly usageLimits: ProviderUsageLimits;

  abstract isEnabled(): boolean;

  abstract findOrCreateCustomer(request: ProviderCustomerRequest): Promise<string>;

  abstract startCheckout(request: ProviderCheckoutRequest): Promise<ProviderCheckout>;

  abstract closeCheckout(checkoutId: string): Promise<void>;

  abstract startPayment(providerCustomerId: string): Promise<ProviderPaymentForm>;

  abstract listSubscriptions(providerCustomerId: string): Promise<ProviderCustomerSubscription[]>;

  abstract readCard(confirmationToken: string): Promise<ProviderCard>;

  abstract pay(request: ProviderPaymentRequest): Promise<ProviderPaymentResult>;

  abstract finishPayment(providerSubscriptionId: string): Promise<ProviderPaymentResult>;

  abstract createManagementUrl(providerCustomerId: string, returnUrl: string): Promise<string>;

  abstract replacePaymentMethod(request: ProviderPaymentMethodRequest): Promise<ProviderPaymentMethodResult>;

  abstract getCardSetup(setupIntentId: string): Promise<ProviderCardSetup | null>;

  abstract finishPaymentMethod(
    setupIntentId: string,
    subscription: ProviderPaymentMethodTarget,
  ): Promise<ProviderPaymentMethodResult>;

  abstract payOpenInvoices(providerSubscriptionId: string): Promise<void>;

  abstract getPrice(providerPriceId: string): Promise<ProviderPrice>;

  abstract getCurrentPrice(providerPriceId?: string): Promise<ProviderCurrentPrice>;

  abstract reportUsage(report: ProviderUsageReport): Promise<void>;

  abstract getSubscription(providerSubscriptionId: string): Promise<ProviderSubscription | null>;

  abstract getInvoice(providerInvoiceId: string): Promise<ProviderInvoice>;

  abstract getRecentInvoices(providerSubscriptionId: string, since: Date): Promise<ProviderInvoice[]>;

  abstract getPaymentFailure(providerSubscriptionId: string): Promise<ProviderPaymentFailure | null>;

  abstract cancel(providerSubscriptionId: string): Promise<void>;

  abstract cancelNow(providerSubscriptionId: string): Promise<void>;

  abstract cancelNowAndInvoice(providerSubscriptionId: string): Promise<void>;

  abstract reactivate(providerSubscriptionId: string): Promise<void>;

  abstract resendStatement(providerInvoiceId: string): Promise<void>;

  abstract getCustomerDashboardUrl(providerCustomerId: string): string;

  abstract parseEvent(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): ProviderEvent;
}
