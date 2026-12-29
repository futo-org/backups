use backups_shared::jwt::{JwtDuration, JwtRepository, JwtSignOptions, JwtVerifyOptions};
use component::{Ctx, Error, Maybe, Result, component};
use js_compat::{JsDate, JsObject, JsValue};

use crate::constants::{IP_CONFIRMATION_MS, PAYMENT_PENDING_MS};
use crate::dto::api::auth::AuthDto;
use crate::dto::billing::BillingDto;
use crate::dto::billing::{
    BillingCheckoutDto, BillingCheckoutRequestDto, BillingCountriesDto, BillingCountry, BillingPaymentDto,
    BillingPaymentFinishRequestDto, BillingPaymentForm, BillingPaymentMethodDto, BillingPaymentMethodForm,
    BillingPaymentMethodResultDto, BillingPaymentMethodStatus, BillingPaymentRequestDto, BillingPaymentStatus,
    BillingRedirectDto,
};
use crate::enums::{DatabaseLock, JwtAudience};
use crate::env::Env;
use crate::repositories::billing_customer::{
    BillingCustomerRepository, NewBillingCheckout, NewBillingCustomer, NewBillingTaxEvidence,
};
use crate::repositories::billing_provider::{
    BillingProviderRepository, CustomerSubscriptionState, ProviderCard, ProviderCheckoutRequest,
    ProviderCustomerRequest, ProviderPaymentMethodRequest, ProviderPaymentMethodResult, ProviderPaymentMethodTarget,
    ProviderPaymentRequest, ProviderPaymentResult,
};
use crate::repositories::billing_subscription::BillingSubscriptionRepository;
use crate::repositories::database::DatabaseRepository;
use crate::repositories::user::{UserIdentity, UserRepository};
use crate::schema::enums::{BillingEvidenceSource, BillingRoute, BillingStatus};
use crate::schema::tables::billing_customer::BillingCustomer;
use crate::services::billing::BillingService;
use crate::services::billing_subscription::BillingSubscriptionService;
use crate::types::billing::BillingSubscription;
use crate::utils::billing::{is_open, route_for_country};
use crate::utils::country::{CHECKOUT_COUNTRIES, country_name};
use crate::utils::exceptions::{to_http_error, unprocessable_entity};
use crate::utils::js::{join_url, parse_url};
use crate::utils::usage_math::format_utc_day;

const SUBSCRIBED: &str =
    "You have a subscription. Cancel it on the billing page, then join this family once it has ended.";

#[derive(Clone, Copy, PartialEq, Eq)]
enum PaymentInProgress {
    Subscribed,
    Pending,
}

#[derive(Clone)]
struct Payer {
    user_id: String,
    connection_id: Option<String>,
}

#[derive(Clone)]
enum CardChange {
    Replace { payer: Payer, confirmation_token: String, request_ip: Option<String> },
    Finish { setup_intent_id: String },
}

struct ChangedCard {
    result: ProviderPaymentMethodResult,
    provider_subscription_id: String,
}

impl From<&AuthDto> for Payer {
    fn from(auth: &AuthDto) -> Self {
        Self { user_id: auth.id.clone(), connection_id: auth.connection_id.clone().filter(|id| !id.is_empty()) }
    }
}

fn foreign_checkout() -> Error {
    Error::not_found("This checkout does not belong to your account")
}

fn unmanaged_customer() -> Error {
    Error::bad_request("Subscribe before managing payment details")
}

/// A subscription that is neither ended nor still waiting for its first payment.
fn subscribed(subscription: Option<&BillingSubscription>) -> Option<&BillingSubscription> {
    subscription.filter(|open| is_open(subscription) && open.status != BillingStatus::New)
}

fn non_empty(text: Option<&String>) -> Option<&String> {
    text.filter(|text| !text.is_empty())
}

#[component]
pub struct BillingCheckoutService {
    ctx: Ctx,
    billing: BillingService,
    billing_subscriptions: BillingSubscriptionService,
    customers: BillingCustomerRepository,
    subscriptions: BillingSubscriptionRepository,
    provider: BillingProviderRepository,
    users: UserRepository,
    database: DatabaseRepository,
    jwt: JwtRepository,
}

#[component]
impl BillingCheckoutService {
    #[expect(clippy::too_many_arguments)]
    pub fn new(
        ctx: Ctx,
        billing: BillingService,
        billing_subscriptions: BillingSubscriptionService,
        customers: BillingCustomerRepository,
        subscriptions: BillingSubscriptionRepository,
        provider: BillingProviderRepository,
        users: UserRepository,
        database: DatabaseRepository,
        jwt: JwtRepository,
    ) -> Self {
        Self { ctx, billing, billing_subscriptions, customers, subscriptions, provider, users, database, jwt }
    }

    pub async fn start_checkout(&self, auth: &AuthDto, dto: &BillingCheckoutRequestDto) -> Result<BillingCheckoutDto> {
        self.billing.ensure_enabled()?;
        let Some(route) = route_for_country(&self.ctx, &dto.country) else {
            let country = country_name(&dto.country)?;
            return Err(unprocessable_entity(format!("FUTO Backups cannot take payments from {country} yet")));
        };

        let (service, payer, country) = (self.clone(), Payer::from(auth), dto.country.clone());
        let open = move || {
            let (service, payer, country) = (service.clone(), payer.clone(), country.clone());
            async move { service.open_checkout(&payer, country, route).await }
        };
        let (checkout, cancelled_payments) = self.database.with_key(DatabaseLock::UserBilling, &auth.id, open).await?;

        self.sync_cancelled_payments(&cancelled_payments).await?;
        Ok(checkout)
    }

    async fn open_checkout(
        &self,
        payer: &Payer,
        country: String,
        route: BillingRoute,
    ) -> Result<(BillingCheckoutDto, Vec<String>)> {
        self.refuse_if_family_member(&payer.user_id).await?;
        let (customer, sub) = self.get_or_create_customer(&payer.user_id).await?;
        self.refuse_if_subscribed(&customer.id).await?;
        self.close_open_checkouts(&customer.id).await?;
        let cancelled_payments = self.refuse_if_payment_in_progress(&customer.provider_customer_id, None).await?;
        if route == BillingRoute::SelfManaged {
            let form = self.provider.start_payment(&customer.provider_customer_id).await?;
            let payment = BillingPaymentForm {
                publishable_key: form.publishable_key,
                customer_session_client_secret: form.customer_session_client_secret,
                ip_confirmation_url: self.ip_confirmation_url(payer)?,
            };
            return Ok((BillingCheckoutDto { url: None, payment: Some(payment) }, cancelled_payments));
        }

        let request = ProviderCheckoutRequest {
            provider_customer_id: customer.provider_customer_id,
            sub,
            country,
            return_url: Env::new(&self.ctx).billing_return_url(),
        };
        let checkout = self.provider.start_checkout(request).await?;

        let opened = NewBillingCheckout {
            billing_customer_id: customer.id,
            provider: self.provider.name(),
            provider_checkout_id: checkout.id,
            route,
            expires_at: checkout.expires_at,
        };
        self.customers.create_checkout(opened).await?;

        Ok((BillingCheckoutDto { url: Some(checkout.url), payment: None }, cancelled_payments))
    }

    pub async fn pay(
        &self,
        auth: &AuthDto,
        dto: &BillingPaymentRequestDto,
        request_ip: Option<&str>,
    ) -> Result<BillingPaymentDto> {
        self.billing.ensure_enabled()?;
        if route_for_country(&self.ctx, &dto.country) != Some(BillingRoute::SelfManaged) {
            let country = country_name(&dto.country)?;
            return Err(unprocessable_entity(format!("Pay for {country} through Stripe's page")));
        }

        let (service, payer) = (self.clone(), Payer::from(auth));
        let (request, request_ip) = (dto.clone(), request_ip.map(str::to_owned));
        let pay = move || {
            let (service, payer) = (service.clone(), payer.clone());
            let (request, request_ip) = (request.clone(), request_ip.clone());
            async move { service.pay_locked(&payer, request, request_ip).await }
        };
        let (payment, cancelled_payments) = self.database.with_key(DatabaseLock::UserBilling, &auth.id, pay).await?;

        self.sync_cancelled_payments(&cancelled_payments).await?;
        self.settle(payment).await
    }

    async fn pay_locked(
        &self,
        payer: &Payer,
        dto: BillingPaymentRequestDto,
        request_ip: Option<String>,
    ) -> Result<(ProviderPaymentResult, Vec<String>)> {
        let BillingPaymentRequestDto { country, confirmation_token } = dto;
        self.refuse_if_family_member(&payer.user_id).await?;
        let (customer, sub) = self.get_or_create_customer(&payer.user_id).await?;
        self.refuse_if_subscribed(&customer.id).await?;
        let ip_address = self.tax_evidence_ip(payer, &customer, request_ip)?;
        self.close_open_checkouts(&customer.id).await?;
        let cancelled_payments =
            self.refuse_if_payment_in_progress(&customer.provider_customer_id, Some(&confirmation_token)).await?;

        let card = self.read_card(&confirmation_token, &country).await.map_err(to_http_error)?;
        let request = ProviderPaymentRequest {
            provider_customer_id: customer.provider_customer_id,
            sub,
            billing_country: country.clone(),
            confirmation_token,
        };
        let payment = self.provider.pay(request).await.map_err(to_http_error)?;

        self.record_tax_evidence(customer.id, country, card, ip_address).await?;
        Ok((payment, cancelled_payments))
    }

    pub async fn finish_payment(
        &self,
        user_id: &str,
        dto: &BillingPaymentFinishRequestDto,
    ) -> Result<BillingPaymentDto> {
        self.billing.ensure_enabled()?;
        let (service, id, subscription_id) = (self.clone(), user_id.to_owned(), dto.subscription.clone());
        let finish = move || {
            let (service, user_id, subscription_id) = (service.clone(), id.clone(), subscription_id.clone());
            async move { service.finish_payment_locked(&user_id, &subscription_id).await }
        };
        let payment = self.database.with_key(DatabaseLock::UserBilling, user_id, finish).await?;

        self.settle(payment).await
    }

    async fn finish_payment_locked(&self, user_id: &str, subscription_id: &str) -> Result<ProviderPaymentResult> {
        let UserIdentity { sub, .. } = self.get_user(user_id).await?;
        let subscription = self.provider.get_subscription(subscription_id).await?;
        let owned = subscription.is_some_and(|subscription| {
            subscription.sub == Some(sub) && non_empty(subscription.billing_country.as_ref()).is_some()
        });
        if !owned {
            return Err(foreign_checkout());
        }
        self.provider.finish_payment(subscription_id).await.map_err(to_http_error)
    }

    pub async fn close_checkouts_to_join_family(&self, user_id: &str) -> Result<Vec<String>> {
        let Some(customer) = self.customers.get_customer_by_user(user_id).await? else {
            return Ok(Vec::new());
        };

        let subscription = self.subscriptions.get_latest_subscription(&customer.id).await?;
        if let Some(open) = subscribed(subscription.as_ref()) {
            return Err(Error::conflict(match open.cancel_at {
                Some(cancel_at) => format!(
                    "Your subscription ends on {}. You can join this family after that.",
                    format_utc_day(cancel_at)
                ),
                None => SUBSCRIBED.to_owned(),
            }));
        }

        self.billing.ensure_enabled()?;
        self.close_open_checkouts(&customer.id).await?;

        let (payment, cancelled_payments) = self.find_payment_in_progress(&customer.provider_customer_id, None).await?;
        match payment {
            Some(PaymentInProgress::Subscribed) => Err(Error::conflict(SUBSCRIBED)),
            Some(PaymentInProgress::Pending) => Err(Error::conflict(
                "Your bank is still checking a payment for your account. Try joining again in 15 minutes.",
            )),
            None => Ok(cancelled_payments),
        }
    }

    pub async fn sync_cancelled_payments(&self, provider_subscription_ids: &[String]) -> Result<()> {
        for provider_subscription_id in provider_subscription_ids {
            self.billing_subscriptions
                .sync_subscription(provider_subscription_id, "unfinished payment cancelled")
                .await?;
        }
        Ok(())
    }

    pub fn get_countries(&self) -> BillingCountriesDto {
        let describe = |code: &String| {
            let route = route_for_country(&self.ctx, code);
            BillingCountry { code: code.clone(), supported: route.is_some(), route }
        };
        BillingCountriesDto { countries: CHECKOUT_COUNTRIES.iter().map(describe).collect() }
    }

    pub async fn create_management_url(&self, user_id: &str) -> Result<BillingRedirectDto> {
        self.billing.ensure_enabled()?;
        let customer = self.customers.get_customer_by_user(user_id).await?.ok_or_else(unmanaged_customer)?;
        let return_url = Env::new(&self.ctx).billing_return_url();
        let url = self.provider.create_management_url(&customer.provider_customer_id, &return_url).await?;
        Ok(BillingRedirectDto { url })
    }

    pub async fn start_payment_method(&self, auth: &AuthDto) -> Result<BillingPaymentMethodDto> {
        self.billing.ensure_enabled()?;
        let payer = Payer::from(auth);
        let customer = self.customers.get_customer_by_user(&payer.user_id).await?.ok_or_else(unmanaged_customer)?;

        let subscription = self.subscriptions.get_latest_subscription(&customer.id).await?;
        let self_managed = subscription.filter(|subscription| subscription.route == BillingRoute::SelfManaged);
        let country = self_managed.and_then(|subscription| subscription.billing_country);
        if let Some(country) = country.filter(|country| !country.is_empty()) {
            let form = self.provider.start_payment(&customer.provider_customer_id).await?;
            let form = BillingPaymentMethodForm {
                publishable_key: form.publishable_key,
                customer_session_client_secret: form.customer_session_client_secret,
                ip_confirmation_url: self.ip_confirmation_url(&payer)?,
                country,
            };
            return Ok(BillingPaymentMethodDto { url: None, form: Some(form) });
        }

        let mut return_url = parse_url(&Env::new(&self.ctx).billing_return_url())?;
        return_url.set_search_param("payment_method", "updated");
        let url = self.provider.create_management_url(&customer.provider_customer_id, return_url.href()).await?;
        Ok(BillingPaymentMethodDto { url: Some(url), form: None })
    }

    pub async fn replace_payment_method(
        &self,
        auth: &AuthDto,
        confirmation_token: &str,
        request_ip: Option<&str>,
    ) -> Result<BillingPaymentMethodResultDto> {
        let change = CardChange::Replace {
            payer: Payer::from(auth),
            confirmation_token: confirmation_token.to_owned(),
            request_ip: request_ip.map(str::to_owned),
        };
        self.change_self_managed_card(&auth.id, change).await
    }

    pub async fn finish_payment_method(
        &self,
        user_id: &str,
        setup_intent_id: &str,
    ) -> Result<BillingPaymentMethodResultDto> {
        let change = CardChange::Finish { setup_intent_id: setup_intent_id.to_owned() };
        self.change_self_managed_card(user_id, change).await
    }

    pub async fn confirm_ip(&self, token: &str, ip_address: Option<&str>) -> Result<()> {
        let audience = Some(JwtAudience::BillingIpConfirmation.as_str().to_owned());
        let options = JwtVerifyOptions { audience, subject: None };
        let claims = self.jwt.verify(token, options).map_err(|_| {
            Error::bad_request("This link to confirm your IP address has expired. Reload the page and try again.")
        })?;
        let user_id = claims.get("sub").and_then(JsValue::as_str).unwrap_or_default();

        let confirmation = self.customers.update_confirmed_ip(user_id, ip_address).await?;
        if confirmation.num_updated_rows.0 == 0 {
            return Err(Error::not_found("Start a checkout before confirming your IP address"));
        }
        Ok(())
    }

    pub async fn retry_payment(&self, user_id: &str) -> Result<BillingDto> {
        self.billing.ensure_enabled()?;
        let (service, id) = (self.clone(), user_id.to_owned());
        let retry = move || {
            let (service, user_id) = (service.clone(), id.clone());
            async move { service.retry_payment_locked(&user_id).await }
        };
        let provider_subscription_id = self.database.with_key(DatabaseLock::UserBilling, user_id, retry).await?;

        self.billing_subscriptions.sync_subscription(&provider_subscription_id, "payment retried").await?;
        self.billing.get_status(user_id).await
    }

    async fn retry_payment_locked(&self, user_id: &str) -> Result<String> {
        let subscription = self.subscriptions.get_latest_subscription_by_user(user_id).await?;
        let open = is_open(subscription.as_ref());
        let subscription =
            subscription.filter(|_| open).ok_or_else(|| Error::conflict("You have no subscription to pay for"))?;
        self.collect(&subscription.provider_subscription_id).await?;
        Ok(subscription.provider_subscription_id)
    }

    async fn change_self_managed_card(
        &self,
        user_id: &str,
        change: CardChange,
    ) -> Result<BillingPaymentMethodResultDto> {
        self.billing.ensure_enabled()?;
        let (service, id) = (self.clone(), user_id.to_owned());
        let change = move || {
            let (service, user_id, change) = (service.clone(), id.clone(), change.clone());
            async move { service.change_card_locked(&user_id, change).await }
        };
        let changed = self.database.with_key(DatabaseLock::UserBilling, user_id, change).await?;

        match changed.result {
            ProviderPaymentMethodResult::RequiresAction { setup_intent_id, client_secret } => {
                Ok(BillingPaymentMethodResultDto {
                    status: BillingPaymentMethodStatus::RequiresAction,
                    setup_intent: setup_intent_id,
                    client_secret: Some(client_secret),
                })
            }
            ProviderPaymentMethodResult::Replaced { setup_intent_id } => {
                self.billing_subscriptions
                    .sync_subscription(&changed.provider_subscription_id, "payment retried")
                    .await?;
                Ok(BillingPaymentMethodResultDto {
                    status: BillingPaymentMethodStatus::Replaced,
                    setup_intent: setup_intent_id,
                    client_secret: None,
                })
            }
        }
    }

    async fn change_card_locked(&self, user_id: &str, change: CardChange) -> Result<ChangedCard> {
        let missing = || Error::conflict("You have no subscription to change the card of here");
        let customer = self.customers.get_customer_by_user(user_id).await?.ok_or_else(missing)?;
        let subscription = self.subscriptions.get_latest_subscription(&customer.id).await?;
        let open = is_open(subscription.as_ref());
        let subscription = subscription
            .filter(|subscription| open && subscription.route == BillingRoute::SelfManaged)
            .ok_or_else(missing)?;
        let BillingSubscription { provider_subscription_id, billing_country, .. } = subscription;
        let billing_country = billing_country
            .filter(|country| !country.is_empty())
            .ok_or_else(|| Error::conflict("Your subscription has no billing country. Contact support."))?;

        let target = ProviderPaymentMethodTarget {
            provider_customer_id: customer.provider_customer_id.clone(),
            provider_subscription_id: provider_subscription_id.clone(),
        };
        let changed = match change {
            CardChange::Replace { payer, confirmation_token, request_ip } => {
                self.replace_card(&payer, customer, billing_country, target, confirmation_token, request_ip).await
            }
            CardChange::Finish { setup_intent_id } => self.finish_card(&setup_intent_id, target).await,
        };
        let result = changed.map_err(to_http_error)?;

        if !matches!(result, ProviderPaymentMethodResult::RequiresAction { .. }) {
            self.collect(&provider_subscription_id).await?;
        }
        Ok(ChangedCard { result, provider_subscription_id })
    }

    async fn replace_card(
        &self,
        payer: &Payer,
        customer: BillingCustomer,
        billing_country: String,
        target: ProviderPaymentMethodTarget,
        confirmation_token: String,
        request_ip: Option<String>,
    ) -> Result<ProviderPaymentMethodResult> {
        let ip_address = self.tax_evidence_ip(payer, &customer, request_ip)?;
        let card = self.read_card(&confirmation_token, &billing_country).await?;
        let request = ProviderPaymentMethodRequest {
            provider_customer_id: target.provider_customer_id,
            provider_subscription_id: target.provider_subscription_id,
            confirmation_token,
        };
        let result = self.provider.replace_payment_method(request).await?;

        self.record_tax_evidence(customer.id, billing_country, card, ip_address).await?;
        Ok(result)
    }

    async fn finish_card(
        &self,
        setup_intent_id: &str,
        target: ProviderPaymentMethodTarget,
    ) -> Result<ProviderPaymentMethodResult> {
        let setup = self.provider.get_card_setup(setup_intent_id).await?;
        let owned = setup.is_some_and(|setup| {
            setup.provider_customer_id.as_ref() == Some(&target.provider_customer_id)
                && setup.provider_subscription_id.as_ref() == Some(&target.provider_subscription_id)
        });
        if !owned {
            return Err(foreign_checkout());
        }
        self.provider.finish_payment_method(setup_intent_id, target).await
    }

    async fn collect(&self, provider_subscription_id: &str) -> Result<()> {
        self.provider.pay_open_invoices(provider_subscription_id).await.map_err(to_http_error)
    }

    async fn find_payment_in_progress(
        &self,
        provider_customer_id: &str,
        confirmation_token: Option<&String>,
    ) -> Result<(Option<PaymentInProgress>, Vec<String>)> {
        let subscriptions = self.provider.list_subscriptions(provider_customer_id).await?;
        let confirmation_token = non_empty(confirmation_token);
        let mut cancelled_payments = Vec::new();

        for subscription in subscriptions {
            if confirmation_token.is_some() && subscription.confirmation_token.as_ref() == confirmation_token {
                continue;
            }
            if subscription.state == CustomerSubscriptionState::Entitling {
                return Ok((Some(PaymentInProgress::Subscribed), cancelled_payments));
            }
            if non_empty(subscription.billing_country.as_ref()).is_none() {
                continue;
            }
            if self.ctx.now().millis() - subscription.created_at.millis() < PAYMENT_PENDING_MS {
                return Ok((Some(PaymentInProgress::Pending), cancelled_payments));
            }

            self.provider.cancel_now(&subscription.provider_subscription_id).await?;
            cancelled_payments.push(subscription.provider_subscription_id);
        }

        Ok((None, cancelled_payments))
    }

    async fn refuse_if_payment_in_progress(
        &self,
        provider_customer_id: &str,
        confirmation_token: Option<&String>,
    ) -> Result<Vec<String>> {
        let (payment, cancelled_payments) =
            self.find_payment_in_progress(provider_customer_id, confirmation_token).await?;
        match payment {
            Some(PaymentInProgress::Subscribed) => {
                Err(Error::conflict("The account already has an active subscription"))
            }
            Some(PaymentInProgress::Pending) => {
                Err(Error::conflict("A payment for this account is waiting for the bank"))
            }
            None => Ok(cancelled_payments),
        }
    }

    async fn close_open_checkouts(&self, billing_customer_id: &str) -> Result<()> {
        for checkout in self.customers.get_open_checkouts(billing_customer_id).await? {
            self.provider.close_checkout(&checkout.provider_checkout_id).await?;
            self.customers.mark_checkout_closed(&checkout.id).await?;
        }
        Ok(())
    }

    async fn read_card(&self, confirmation_token: &str, billing_country: &str) -> Result<ProviderCard> {
        let card = self.provider.read_card(confirmation_token).await?;
        match non_empty(card.billing_country.as_ref()) {
            Some(country) if country == billing_country => Ok(card),
            Some(country) => {
                let (issued_in, expected) = (country_name(country)?, country_name(billing_country)?);
                Err(unprocessable_entity(format!(
                    "The card's billing address is in {issued_in}. Choose {issued_in} as your country, or use a card \
                     billed in {expected}."
                )))
            }
            None => {
                let expected = country_name(billing_country)?;
                Err(unprocessable_entity(format!(
                    "Enter the card's billing country, or use a card billed in {expected}."
                )))
            }
        }
    }

    fn ip_confirmation_url(&self, payer: &Payer) -> Result<Option<String>> {
        if payer.connection_id.is_none() {
            return Ok(None);
        }
        let options = JwtSignOptions {
            subject: Some(payer.user_id.clone()),
            audience: Some(JwtAudience::BillingIpConfirmation.as_str().into()),
            expires_in: Some(JwtDuration::Seconds((IP_CONFIRMATION_MS / 1000) as f64)),
        };
        let token = self.jwt.sign(JsObject::new(), options)?;
        let mut url = join_url(&Env::new(&self.ctx).web_base_url(), "/api/billing/ip-confirmation")?;
        url.set_search_param("token", &token);
        Ok(Some(url.href().to_owned()))
    }

    fn tax_evidence_ip(
        &self,
        payer: &Payer,
        customer: &BillingCustomer,
        request_ip: Option<String>,
    ) -> Result<Option<String>> {
        if payer.connection_id.is_none() {
            return Ok(request_ip);
        }
        let is_recent = |at: JsDate| at.millis() > self.ctx.now().millis() - IP_CONFIRMATION_MS;
        let confirmed_ip = non_empty(customer.confirmed_ip.as_ref());
        match confirmed_ip.filter(|_| customer.confirmed_ip_at.is_some_and(is_recent)) {
            Some(confirmed_ip) => Ok(Some(confirmed_ip.clone())),
            None => Err(unprocessable_entity("We could not confirm your IP address. Reload the page and try again.")),
        }
    }

    async fn record_tax_evidence(
        &self,
        billing_customer_id: String,
        billing_country: String,
        card: ProviderCard,
        ip_address: Option<String>,
    ) -> Result<()> {
        let issued = card.card_country.filter(|country| !country.is_empty()).map(|country| NewBillingTaxEvidence {
            billing_customer_id: billing_customer_id.clone(),
            source: BillingEvidenceSource::Provider,
            billing_country: country,
            billing_postcode: Maybe::Absent,
            ip_address: Maybe::Absent,
        });
        let declared = NewBillingTaxEvidence {
            billing_customer_id,
            source: BillingEvidenceSource::Customer,
            billing_country,
            billing_postcode: Maybe::or_null(card.billing_postcode),
            ip_address: Maybe::or_null(ip_address),
        };
        self.customers.create_tax_evidence(std::iter::once(declared).chain(issued).collect()).await
    }

    async fn settle(&self, result: ProviderPaymentResult) -> Result<BillingPaymentDto> {
        match result {
            ProviderPaymentResult::RequiresAction { provider_subscription_id, client_secret } => {
                Ok(BillingPaymentDto {
                    status: BillingPaymentStatus::RequiresAction,
                    subscription: provider_subscription_id,
                    client_secret: Some(client_secret),
                })
            }
            ProviderPaymentResult::Active { provider_subscription_id } => {
                self.billing_subscriptions.sync_subscription(&provider_subscription_id, "payment confirmed").await?;
                Ok(BillingPaymentDto {
                    status: BillingPaymentStatus::Active,
                    subscription: provider_subscription_id,
                    client_secret: None,
                })
            }
        }
    }

    async fn refuse_if_family_member(&self, user_id: &str) -> Result<()> {
        let payer_id = self.billing.get_payer_id(user_id).await?;
        if payer_id == user_id {
            return Ok(());
        }
        let owner = self.get_user(&payer_id).await?;
        Err(Error::forbidden(format!(
            "{} pays for your family's storage, so you do not need a subscription.",
            owner.name
        )))
    }

    async fn refuse_if_subscribed(&self, billing_customer_id: &str) -> Result<()> {
        let subscription = self.subscriptions.get_latest_subscription(billing_customer_id).await?;
        match subscribed(subscription.as_ref()) {
            Some(_) => Err(Error::conflict("The account already has an active subscription")),
            None => Ok(()),
        }
    }

    async fn get_user(&self, user_id: &str) -> Result<UserIdentity> {
        self.users.get_by_id(user_id).await?.ok_or_else(|| Error::bad_request("Account not found"))
    }

    async fn get_or_create_customer(&self, user_id: &str) -> Result<(BillingCustomer, String)> {
        let UserIdentity { sub, email, .. } = self.get_user(user_id).await?;
        if let Some(existing) = self.customers.get_customer_by_user(user_id).await? {
            return Ok((existing, sub));
        }

        let request = ProviderCustomerRequest { sub: sub.clone(), email };
        let provider_customer_id = self.provider.find_or_create_customer(request).await?;
        let customer =
            NewBillingCustomer { user_id: user_id.to_owned(), provider: self.provider.name(), provider_customer_id };
        Ok((self.customers.create_customer(customer).await?, sub))
    }
}
