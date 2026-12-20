import { createHash } from 'node:crypto';
import {
  ForeignCheckoutError,
  ProviderCheckoutRequest,
  ProviderCustomerSubscription,
  ProviderEvent,
  ProviderSubscription,
} from 'src/repositories/billingProvider.repository.js';
import { BillingInactiveReason, BillingStatus } from 'src/schema/enum.js';
import Stripe from 'stripe';

type MappedStatus = Pick<ProviderSubscription, 'status' | 'inactiveReason' | 'paymentFailing'>;

const active = { status: BillingStatus.Active, inactiveReason: null, paymentFailing: false };
const cancelled = {
  status: BillingStatus.Inactive,
  inactiveReason: BillingInactiveReason.Cancelled,
  paymentFailing: false,
};

const subscriptionStatuses: Record<string, MappedStatus> = {
  incomplete: { status: BillingStatus.New, inactiveReason: null, paymentFailing: false },
  incomplete_expired: cancelled,
  trialing: active,
  active,
  past_due: { ...active, paymentFailing: true },
  unpaid: { status: BillingStatus.Inactive, inactiveReason: BillingInactiveReason.PaymentFailed, paymentFailing: true },
  paused: {
    status: BillingStatus.Inactive,
    inactiveReason: BillingInactiveReason.PaymentFailed,
    paymentFailing: false,
  },
  canceled: cancelled,
};

export const customerSubscriptionStates: Record<string, ProviderCustomerSubscription['state']> = {
  active: 'entitling',
  trialing: 'entitling',
  past_due: 'entitling',
  incomplete: 'incomplete',
};

export const subscriptionStatus = (subscription: Pick<Stripe.Subscription, 'status' | 'pending_setup_intent'>) =>
  subscription.status === 'active' && subscription.pending_setup_intent ? 'incomplete' : subscription.status;

export const toBillingStatus = (stripeStatus: string): MappedStatus => {
  const status = subscriptionStatuses[stripeStatus];

  if (!status) {
    throw new Error(`Unknown Stripe subscription status "${stripeStatus}"`);
  }

  return status;
};

export const fromUnix = (seconds: number) => new Date(seconds * 1000);

export const declineReason = (error: { raw: unknown }) => {
  const raw = error.raw as { message?: string } | undefined;

  return raw?.message || 'The card was not accepted. Try another card.';
};

export const isNotFound = (error: unknown) => error instanceof Stripe.errors.StripeError && error.statusCode === 404;

export const ensureConfirmationToken = (confirmationToken: string) => {
  if (!confirmationToken.startsWith('ctoken_')) {
    throw new ForeignCheckoutError('Not a confirmation token');
  }
};

export const metadataSubOf = (subscription: Stripe.Subscription) =>
  subscription.metadata.sub || (subscription.customer as Stripe.Customer).metadata?.sub || null;

export const createIdempotencyKey = (action: string, identifier: string) =>
  `${action}-${createHash('sha256').update(identifier).digest('hex')}`;

export const checkoutSessionParams = (
  { providerCustomerId, sub, country, returnUrl }: ProviderCheckoutRequest,
  priceId: string,
): Stripe.Checkout.SessionCreateParams => ({
  mode: 'subscription',
  ui_mode: 'hosted_page',
  managed_payments: { enabled: true },
  line_items: [{ price: priceId }],
  customer: providerCustomerId,
  client_reference_id: sub,
  metadata: { sub },
  subscription_data: { metadata: { sub } },
  success_url: `${returnUrl}?session_id={CHECKOUT_SESSION_ID}`,
  cancel_url: `${returnUrl}?country=${country}`,
});

export const idOf = (reference: string | { id: string } | null | undefined) =>
  typeof reference === 'string' ? reference : (reference?.id ?? null);

export const isForProduct = (subscription: Pick<Stripe.Subscription, 'items'>, productId: string) =>
  subscription.items.data.some((item) => idOf(item.price.product) === productId);

export const subjectOf = (
  event: Stripe.Event,
): Pick<ProviderEvent, 'subscriptionId' | 'invoiceId' | 'problem' | 'checkout'> => {
  switch (event.type) {
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      return { subscriptionId: event.data.object.id, invoiceId: null, problem: null };
    }

    case 'checkout.session.completed': {
      const session = event.data.object;
      return {
        subscriptionId: idOf(session.subscription),
        invoiceId: null,
        problem: null,
        checkout: {
          id: session.id,
          customerId: idOf(session.customer),
          country: session.customer_details?.address?.country ?? null,
          setupIntentId: idOf(session.setup_intent),
        },
      };
    }

    case 'invoice.created':
    case 'invoice.updated':
    case 'invoice.finalized':
    case 'invoice.finalization_failed':
    case 'invoice.paid':
    case 'invoice.payment_failed':
    case 'invoice.payment_action_required':
    case 'invoice.marked_uncollectible':
    case 'invoice.voided': {
      const invoice = event.data.object;

      return {
        subscriptionId: idOf(invoice.parent?.subscription_details?.subscription),
        invoiceId: invoice.id,
        problem: invoice.last_finalization_error
          ? `Invoice ${invoice.id} could not be finalized, so it is not being charged: ${invoice.last_finalization_error.message}`
          : null,
      };
    }

    case 'invoice.deleted': {
      return {
        subscriptionId: idOf(event.data.object.parent?.subscription_details?.subscription),
        invoiceId: null,
        problem: null,
      };
    }

    default: {
      return { subscriptionId: null, invoiceId: null, problem: null };
    }
  }
};
