import { JwtRepository } from '@common/server/jwt';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { IP_CONFIRMATION_MS, PAYMENT_PENDING_MS } from 'src/constants.js';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import {
  BillingCheckoutRequestDto,
  BillingCountriesDto,
  BillingPaymentFinishRequestDto,
  BillingPaymentRequestDto,
} from 'src/dto/billing.dto.js';
import { DatabaseLock, JwtAudience } from 'src/enum.js';
import { env } from 'src/env.js';
import { BillingCustomerRepository } from 'src/repositories/billingCustomer.repository.js';
import {
  BillingProviderRepository,
  ProviderCard,
  ProviderPaymentMethodResult,
  ProviderPaymentResult,
} from 'src/repositories/billingProvider.repository.js';
import { BillingSubscriptionRepository } from 'src/repositories/billingSubscription.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { BillingEvidenceSource, BillingRoute, BillingStatus } from 'src/schema/enum.js';
import { BillingService } from 'src/services/billing.service.js';
import { BillingSubscriptionService } from 'src/services/billingSubscription.service.js';
import { BillingSubscription } from 'src/types/billing.js';
import { isOpen, routeForCountry } from 'src/utils/billing.js';
import { paymentAuthorization } from 'src/utils/billingAuthorization.js';
import { CHECKOUT_COUNTRIES, countryName } from 'src/utils/country.js';
import { toHttpError } from 'src/utils/exceptions.js';
import { formatUtcDay } from 'src/utils/usageMath.js';

@Injectable()
export class BillingCheckoutService {
  constructor(
    private readonly billing: BillingService,
    private readonly billingSubscriptions: BillingSubscriptionService,
    private readonly customers: BillingCustomerRepository,
    private readonly subscriptions: BillingSubscriptionRepository,
    private readonly provider: BillingProviderRepository,
    private readonly users: UserRepository,
    private readonly database: DatabaseRepository,
    private readonly jwt: JwtRepository,
  ) {}

  async startCheckout({ id: userId, connectionId }: AuthDto, dto: BillingCheckoutRequestDto) {
    this.billing.ensureEnabled();

    const route = routeForCountry(dto.country);

    if (!route) {
      throw new UnprocessableEntityException(`FUTO Backups cannot take payments from ${countryName(dto.country)} yet`);
    }

    const authorization = await this.validatePaymentAuthorization(route, dto.authorization);
    const acceptedAt = new Date();

    const { checkout, cancelledPayments } = await this.database.withLock(DatabaseLock.UserBilling, userId, async () => {
      await this.refuseIfFamilyMember(userId);
      const { customer, sub } = await this.getOrCreateCustomer(userId);
      await this.refuseIfSubscribed(customer.id);
      await this.closeOpenCheckouts(customer.id);
      const cancelledPayments = await this.refuseIfPaymentInProgress(customer.providerCustomerId);
      if (route === BillingRoute.SelfManaged) {
        const payment = await this.provider.startPayment(customer.providerCustomerId);
        const ipConfirmationUrl = connectionId ? this.createIpConfirmationUrl(userId) : null;

        return { checkout: { url: null, payment: { ...payment, ipConfirmationUrl } }, cancelledPayments };
      }

      const checkout = await this.provider.startCheckout({
        providerCustomerId: customer.providerCustomerId,
        sub,
        country: dto.country,
        returnUrl: env.BILLING_RETURN_URL,
      });

      await this.customers.createCheckout(
        {
          billingCustomerId: customer.id,
          provider: this.provider.name,
          providerCheckoutId: checkout.id,
          route,
          expiresAt: checkout.expiresAt,
        },
        authorization && { ...authorization, userId, selectedCountry: dto.country, acceptedAt },
      );

      return { checkout: { url: checkout.url, payment: null }, cancelledPayments };
    });

    await this.syncCancelledPayments(cancelledPayments);
    return checkout;
  }

  async pay({ id: userId, connectionId }: AuthDto, dto: BillingPaymentRequestDto, requestIp: string | null) {
    this.billing.ensureEnabled();
    if (routeForCountry(dto.country) !== BillingRoute.SelfManaged) {
      throw new UnprocessableEntityException(`Pay for ${countryName(dto.country)} through Stripe's page`);
    }

    const { payment, cancelledPayments } = await this.database.withLock(DatabaseLock.UserBilling, userId, async () => {
      await this.refuseIfFamilyMember(userId);
      const { customer, sub } = await this.getOrCreateCustomer(userId);
      await this.refuseIfSubscribed(customer.id);
      const ipAddress = this.taxEvidenceIp(connectionId, customer, requestIp);
      await this.closeOpenCheckouts(customer.id);
      const cancelledPayments = await this.refuseIfPaymentInProgress(
        customer.providerCustomerId,
        dto.confirmationToken,
      );

      let card;
      let result;

      try {
        card = await this.readCard(dto.confirmationToken, dto.country);
        result = await this.provider.pay({
          providerCustomerId: customer.providerCustomerId,
          sub,
          billingCountry: dto.country,
          confirmationToken: dto.confirmationToken,
        });
      } catch (error) {
        throw toHttpError(error);
      }

      await this.recordTaxEvidence(customer.id, dto.country, card, ipAddress);
      return { payment: result, cancelledPayments };
    });

    await this.syncCancelledPayments(cancelledPayments);
    return this.settle(payment);
  }

  async finishPayment(userId: string, dto: BillingPaymentFinishRequestDto) {
    this.billing.ensureEnabled();
    const payment = await this.database.withLock(DatabaseLock.UserBilling, userId, async () => {
      const { sub } = await this.getUser(userId);
      const subscription = await this.provider.getSubscription(dto.subscription);

      if (subscription?.sub !== sub || !subscription.billingCountry) {
        throw new NotFoundException('This checkout does not belong to your account');
      }

      let result;

      try {
        result = await this.provider.finishPayment(dto.subscription);
      } catch (error) {
        throw toHttpError(error);
      }

      return result;
    });

    return this.settle(payment);
  }

  async closeCheckoutsToJoinFamily(userId: string) {
    const customer = await this.customers.getCustomerByUser(userId);

    if (!customer) {
      return [];
    }

    const subscription = await this.subscriptions.getLatestSubscription(customer.id);

    if (isOpen(subscription) && subscription.status !== BillingStatus.New) {
      throw new ConflictException(
        subscription.cancelAt
          ? `Your subscription ends on ${formatUtcDay(subscription.cancelAt)}. You can join this family after that.`
          : 'You have a subscription. Cancel it on the billing page, then join this family once it has ended.',
      );
    }

    this.billing.ensureEnabled();
    await this.closeOpenCheckouts(customer.id);

    const { payment, cancelledPayments } = await this.findPaymentInProgress(customer.providerCustomerId);

    if (payment === 'subscribed') {
      throw new ConflictException(
        'You have a subscription. Cancel it on the billing page, then join this family once it has ended.',
      );
    }

    if (payment === 'pending') {
      throw new ConflictException(
        'Your bank is still checking a payment for your account. Try joining again in 15 minutes.',
      );
    }

    return cancelledPayments;
  }

  async syncCancelledPayments(providerSubscriptionIds: string[]) {
    for (const providerSubscriptionId of providerSubscriptionIds) {
      await this.billingSubscriptions.syncSubscription(providerSubscriptionId, 'unfinished payment cancelled');
    }
  }

  getCountries(): BillingCountriesDto {
    return {
      countries: CHECKOUT_COUNTRIES.map((code) => {
        const route = routeForCountry(code);

        return { code, supported: route !== null, route };
      }),
    };
  }

  async createManagementUrl(userId: string) {
    this.billing.ensureEnabled();
    const customer = await this.customers.getCustomerByUser(userId);

    if (!customer) {
      throw new BadRequestException('Subscribe before managing payment details');
    }

    return { url: await this.provider.createManagementUrl(customer.providerCustomerId, env.BILLING_RETURN_URL) };
  }

  async startPaymentMethod({ id: userId, connectionId }: AuthDto) {
    this.billing.ensureEnabled();
    const customer = await this.customers.getCustomerByUser(userId);

    if (!customer) {
      throw new BadRequestException('Subscribe before managing payment details');
    }

    const subscription = await this.subscriptions.getLatestSubscription(customer.id);

    if (subscription?.route === BillingRoute.SelfManaged && subscription.billingCountry) {
      const form = await this.provider.startPayment(customer.providerCustomerId);
      const ipConfirmationUrl = connectionId ? this.createIpConfirmationUrl(userId) : null;

      return { url: null, form: { ...form, ipConfirmationUrl, country: subscription.billingCountry } };
    }

    const returnUrl = new URL(env.BILLING_RETURN_URL);
    returnUrl.searchParams.set('payment_method', 'updated');
    return { url: await this.provider.createManagementUrl(customer.providerCustomerId, returnUrl.href), form: null };
  }

  replacePaymentMethod({ id: userId, connectionId }: AuthDto, confirmationToken: string, requestIp: string | null) {
    return this.withSelfManagedSubscription(userId, async (subscription, customer) => {
      const ipAddress = this.taxEvidenceIp(connectionId, customer, requestIp);
      const card = await this.readCard(confirmationToken, subscription.billingCountry);
      const result = await this.provider.replacePaymentMethod({
        providerCustomerId: customer.providerCustomerId,
        providerSubscriptionId: subscription.providerSubscriptionId,
        confirmationToken,
      });

      await this.recordTaxEvidence(customer.id, subscription.billingCountry, card, ipAddress);
      return result;
    });
  }

  finishPaymentMethod(userId: string, setupIntentId: string) {
    return this.withSelfManagedSubscription(userId, async (subscription, customer) => {
      const target = {
        providerCustomerId: customer.providerCustomerId,
        providerSubscriptionId: subscription.providerSubscriptionId,
      };

      const setup = await this.provider.getCardSetup(setupIntentId);

      if (
        setup?.providerCustomerId !== target.providerCustomerId ||
        setup.providerSubscriptionId !== target.providerSubscriptionId
      ) {
        throw new NotFoundException('This checkout does not belong to your account');
      }

      return this.provider.finishPaymentMethod(setupIntentId, target);
    });
  }

  async confirmIp(token: string, ipAddress: string | null) {
    let payload: { sub: string };
    try {
      payload = this.jwt.verify(token, { audience: JwtAudience.BillingIpConfirmation });
    } catch {
      throw new BadRequestException('This link to confirm your IP address has expired. Reload the page and try again.');
    }

    const confirmation = await this.customers.updateConfirmedIp(payload.sub, ipAddress);

    if (confirmation.numUpdatedRows === 0n) {
      throw new NotFoundException('Start a checkout before confirming your IP address');
    }
  }

  async retryPayment(userId: string) {
    this.billing.ensureEnabled();
    const providerSubscriptionId = await this.database.withLock(DatabaseLock.UserBilling, userId, async () => {
      const subscription = await this.subscriptions.getLatestSubscriptionByUser(userId);

      if (!isOpen(subscription)) {
        throw new ConflictException('You have no subscription to pay for');
      }

      await this.collect(subscription.providerSubscriptionId);
      return subscription.providerSubscriptionId;
    });

    await this.billingSubscriptions.syncSubscription(providerSubscriptionId, 'payment retried');
    return this.billing.getStatus(userId);
  }

  private async validatePaymentAuthorization(route: BillingRoute, choice: BillingCheckoutRequestDto['authorization']) {
    if (route !== BillingRoute.ProviderMerchant || !env.BILLING_PAYMENT_TERMS_VERSION) {
      if (choice) {
        throw new BadRequestException('Payment options have changed. Refresh Billing and try again.');
      }
      return;
    }

    if (!choice?.accepted) {
      throw new BadRequestException('Review the current payment authorization before continuing.');
    }
    const price = await this.provider.getCurrentPrice().catch((error: unknown) => {
      throw new ServiceUnavailableException('Pricing is unavailable. Refresh Billing to try again.', { cause: error });
    });
    const authorization = paymentAuthorization(price);
    if (choice.version !== authorization.authorizationVersion) {
      throw new BadRequestException('Payment terms have changed. Refresh Billing and review the new authorization.');
    }
    return authorization;
  }

  private async withSelfManagedSubscription(
    userId: string,
    changeCard: (
      subscription: BillingSubscription & { billingCountry: string },
      customer: { id: string; providerCustomerId: string; confirmedIp: string | null; confirmedIpAt: Date | null },
    ) => Promise<ProviderPaymentMethodResult>,
  ) {
    this.billing.ensureEnabled();
    const change = await this.database.withLock(DatabaseLock.UserBilling, userId, async () => {
      const customer = await this.customers.getCustomerByUser(userId);
      const subscription = customer ? await this.subscriptions.getLatestSubscription(customer.id) : undefined;

      if (!customer || !isOpen(subscription) || subscription.route !== BillingRoute.SelfManaged) {
        throw new ConflictException('You have no subscription to change the card of here');
      }

      const { billingCountry } = subscription;

      if (!billingCountry) {
        throw new ConflictException('Your subscription has no billing country. Contact support.');
      }

      let result;

      try {
        result = await changeCard({ ...subscription, billingCountry }, customer);
      } catch (error) {
        throw toHttpError(error);
      }

      if (result.status !== 'requires_action') {
        await this.collect(subscription.providerSubscriptionId);
      }

      return { result, providerSubscriptionId: subscription.providerSubscriptionId };
    });

    if (change.result.status === 'requires_action') {
      return {
        status: change.result.status,
        setupIntent: change.result.setupIntentId,
        clientSecret: change.result.clientSecret,
      };
    }

    await this.billingSubscriptions.syncSubscription(change.providerSubscriptionId, 'payment retried');
    return { status: change.result.status, setupIntent: change.result.setupIntentId, clientSecret: null };
  }

  private async collect(providerSubscriptionId: string) {
    try {
      await this.provider.payOpenInvoices(providerSubscriptionId);
    } catch (error) {
      throw toHttpError(error);
    }
  }

  private async findPaymentInProgress(providerCustomerId: string, confirmationToken?: string) {
    const subscriptions = await this.provider.listSubscriptions(providerCustomerId);
    const cancelledPayments: string[] = [];

    for (const subscription of subscriptions) {
      if (confirmationToken && subscription.confirmationToken === confirmationToken) {
        continue;
      }

      if (subscription.state === 'entitling') {
        return { payment: 'subscribed' as const, cancelledPayments };
      }

      if (!subscription.billingCountry) {
        continue;
      }

      if (Date.now() - subscription.createdAt.getTime() < PAYMENT_PENDING_MS) {
        return { payment: 'pending' as const, cancelledPayments };
      }

      await this.provider.cancelNow(subscription.providerSubscriptionId);
      cancelledPayments.push(subscription.providerSubscriptionId);
    }

    return { payment: null, cancelledPayments };
  }

  private async refuseIfPaymentInProgress(providerCustomerId: string, confirmationToken?: string) {
    const { payment, cancelledPayments } = await this.findPaymentInProgress(providerCustomerId, confirmationToken);

    if (payment === 'subscribed') {
      throw new ConflictException('The account already has an active subscription');
    }

    if (payment === 'pending') {
      throw new ConflictException('A payment for this account is waiting for the bank');
    }

    return cancelledPayments;
  }

  private async closeOpenCheckouts(billingCustomerId: string) {
    for (const checkout of await this.customers.getOpenCheckouts(billingCustomerId)) {
      await this.provider.closeCheckout(checkout.providerCheckoutId);
      await this.customers.markCheckoutClosed(checkout.id);
    }
  }

  private async readCard(confirmationToken: string, billingCountry: string) {
    const card = await this.provider.readCard(confirmationToken);

    if (!card.billingCountry) {
      throw new UnprocessableEntityException(
        `Enter the card's billing country, or use a card billed in ${countryName(billingCountry)}.`,
      );
    }

    if (card.billingCountry !== billingCountry) {
      throw new UnprocessableEntityException(
        `The card's billing address is in ${countryName(card.billingCountry)}. Choose ${countryName(card.billingCountry)} as your country, or use a card billed in ${countryName(billingCountry)}.`,
      );
    }

    return card;
  }

  private createIpConfirmationUrl(userId: string) {
    const token = this.jwt.sign(
      {},
      { subject: userId, audience: JwtAudience.BillingIpConfirmation, expiresIn: IP_CONFIRMATION_MS / 1000 },
    );
    const url = new URL('/api/billing/ip-confirmation', env.WEB_BASE_URL);
    url.searchParams.set('token', token);

    return url.href;
  }

  private taxEvidenceIp(
    connectionId: string | null,
    { confirmedIp, confirmedIpAt }: { confirmedIp: string | null; confirmedIpAt: Date | null },
    requestIp: string | null,
  ) {
    if (!connectionId) {
      return requestIp;
    }

    if (!confirmedIp || !confirmedIpAt || confirmedIpAt.getTime() <= Date.now() - IP_CONFIRMATION_MS) {
      throw new UnprocessableEntityException('We could not confirm your IP address. Reload the page and try again.');
    }

    return confirmedIp;
  }

  private async recordTaxEvidence(
    billingCustomerId: string,
    billingCountry: string,
    { billingPostcode, cardCountry }: ProviderCard,
    ipAddress: string | null,
  ) {
    const declared = {
      billingCustomerId,
      source: BillingEvidenceSource.Customer,
      billingCountry,
      billingPostcode,
      ipAddress,
    };

    const issued = cardCountry && {
      billingCustomerId,
      source: BillingEvidenceSource.Provider,
      billingCountry: cardCountry,
    };

    await this.customers.createTaxEvidence(issued ? [declared, issued] : [declared]);
  }

  private async settle(result: ProviderPaymentResult) {
    if (result.status === 'requires_action') {
      return { status: result.status, subscription: result.providerSubscriptionId, clientSecret: result.clientSecret };
    }

    await this.billingSubscriptions.syncSubscription(result.providerSubscriptionId, 'payment confirmed');
    return { status: result.status, subscription: result.providerSubscriptionId, clientSecret: null };
  }

  private async refuseIfFamilyMember(userId: string) {
    const payerId = await this.billing.getPayerId(userId);

    if (payerId !== userId) {
      const owner = await this.getUser(payerId);

      throw new ForbiddenException(`${owner.name} pays for your family's storage, so you do not need a subscription.`);
    }
  }

  private async refuseIfSubscribed(billingCustomerId: string) {
    const subscription = await this.subscriptions.getLatestSubscription(billingCustomerId);

    if (isOpen(subscription) && subscription.status !== BillingStatus.New) {
      throw new ConflictException('The account already has an active subscription');
    }
  }

  private async getUser(userId: string) {
    const user = await this.users.getById(userId);

    if (!user) {
      throw new BadRequestException('Account not found');
    }

    return user;
  }

  private async getOrCreateCustomer(userId: string) {
    const user = await this.getUser(userId);
    const existing = await this.customers.getCustomerByUser(userId);

    if (existing) {
      return { customer: existing, sub: user.sub };
    }

    const providerCustomerId = await this.provider.findOrCreateCustomer({ sub: user.sub, email: user.email });
    const customer = await this.customers.createCustomer({ userId, provider: this.provider.name, providerCustomerId });

    return { customer, sub: user.sub };
  }
}
