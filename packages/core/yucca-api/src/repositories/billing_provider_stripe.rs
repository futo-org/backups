use std::sync::{Arc, Mutex, PoisonError};

use bytes::Bytes;
use component::{Ctx, Error, FromJs, Result, component};
use futures::FutureExt;
use futures::future::{BoxFuture, Shared};
use js_compat::uri::encode_uri_component;
use js_compat::{JsDate, JsObject, JsValue, number_to_string};

use super::billing_provider::{
    ProviderCard, ProviderCardSetup, ProviderCheckout, ProviderCheckoutRequest, ProviderCurrentPrice,
    ProviderCustomerRequest, ProviderCustomerSubscription, ProviderEvent, ProviderInvoice, ProviderPaymentFailure,
    ProviderPaymentFailureCard, ProviderPaymentForm, ProviderPaymentMethodRequest, ProviderPaymentMethodResult,
    ProviderPaymentMethodTarget, ProviderPaymentRequest, ProviderPaymentResult, ProviderPrice, ProviderSubscription,
    ProviderUsageLimits, ProviderUsageReport, foreign_checkout_error, invalid_provider_event_error,
    payment_declined_error,
};
use crate::constants::{PRICE_UNIT, STRIPE_MAX_EVENT_AGE_DAYS};
use crate::env::Env;
use crate::schema::enums::{BillingProviderName, BillingRoute};
use crate::stripe::{Call, STRIPE_CARD_ERROR, STRIPE_ERROR, Stripe, construct_event, decimal, path_of};
use crate::utils::js::{at, is_truthy, property, text_at, to_number};
use crate::utils::stripe::{
    checkout_session_params, create_idempotency_key, customer_subscription_state, decline_reason,
    ensure_confirmation_token, from_unix, id_of, is_for_product, is_not_found, metadata_sub_of, subject_of,
    subscription_status, to_billing_status,
};
use crate::utils::usage_math::{price_per_megabyte_month, to_megabyte_months, to_terabyte_months};

const CARD_NOT_ACCEPTED: &str = "The card was not accepted. Try another card.";

/// A promise the class keeps until it fails, so that callers share one request.
type Remembered<T> = Mutex<Option<Shared<BoxFuture<'static, Result<T>>>>>;

#[derive(Clone)]
struct Meter {
    event_name: String,
}

#[component]
pub struct BillingProviderStripeRepository {
    ctx: Ctx,
    client: Mutex<Option<Arc<Stripe>>>,
    meter: Remembered<Meter>,
    configured_price: Remembered<Arc<JsValue>>,
}

#[component]
impl BillingProviderStripeRepository {
    pub fn new(ctx: Ctx) -> Self {
        Self { ctx, client: Mutex::default(), meter: Mutex::default(), configured_price: Mutex::default() }
    }

    #[js(get)]
    pub fn name(&self) -> BillingProviderName {
        BillingProviderName::Stripe
    }

    #[js(get)]
    pub fn usage_limits(&self) -> ProviderUsageLimits {
        ProviderUsageLimits { max_event_age_days: STRIPE_MAX_EVENT_AGE_DAYS as f64 }
    }

    pub fn is_enabled(&self) -> bool {
        !Env::new(&self.ctx).stripe_secret_key().is_empty()
    }

    pub async fn find_or_create_customer(&self, request: ProviderCustomerRequest) -> Result<String> {
        let ProviderCustomerRequest { sub, email } = request;
        let query = format!("metadata['sub']:'{}'", sub.replace('\\', "\\\\").replace('\'', "\\'"));
        let search = Call::get("/v1/customers/search").params(JsObject::new().with("query", query).with("limit", 10));
        let stripe = self.stripe()?;
        let found = stripe.send(&search).await?;
        let mut customers: Vec<_> = items(property(&found, "data")?)?.iter().collect();
        customers.sort_by(|left, right| {
            let created = |customer: &JsValue| customer.get("created").and_then(JsValue::as_f64);
            created(left).partial_cmp(&created(right)).unwrap_or(std::cmp::Ordering::Equal)
        });
        if let Some(customer) = customers.first() {
            return text(property(customer, "id")?);
        }
        let params = JsObject::new().with("email", email).with("metadata", JsObject::new().with("sub", sub.as_str()));
        let key = create_idempotency_key("customer", &sub);
        let created = stripe.send(&Call::post("/v1/customers").params(params).idempotency_key(key)).await?;
        text(property(&created, "id")?)
    }

    pub async fn start_checkout(&self, request: ProviderCheckoutRequest) -> Result<ProviderCheckout> {
        let params = checkout_session_params(&request, &Env::new(&self.ctx).stripe_price_id());
        let session = self.stripe()?.send(&Call::post("/v1/checkout/sessions").params(params)).await?;
        let id = text(property(&session, "id")?)?;
        let Some(url) = non_empty(&session, &["url"]) else {
            return Err(Error::plain(format!("Stripe checkout session {id} has no URL")));
        };
        Ok(ProviderCheckout { id, url, expires_at: unix_at(&session, "expires_at")? })
    }

    pub async fn close_checkout(&self, checkout_id: &str) -> Result<()> {
        let expire = Call::post(format!("{}/expire", path_of("checkout/sessions", checkout_id)));
        match self.stripe()?.send(&expire).await {
            Err(error) if !is_not_found(&error) && !has_status(&error, |status| status == 400.0) => Err(error),
            _ => Ok(()),
        }
    }

    pub async fn start_payment(&self, provider_customer_id: &str) -> Result<ProviderPaymentForm> {
        let features = JsObject::new()
            .with("payment_method_save", "enabled")
            .with("payment_method_save_usage", "off_session")
            .with("payment_method_redisplay", "enabled");
        let element = JsObject::new().with("enabled", true).with("features", features);
        let params = JsObject::new()
            .with("customer", provider_customer_id)
            .with("components", JsObject::new().with("payment_element", element));
        let session = self.stripe()?.send(&Call::post("/v1/customer_sessions").params(params)).await?;
        Ok(ProviderPaymentForm {
            publishable_key: Env::new(&self.ctx).stripe_publishable_key(),
            customer_session_client_secret: text(property(&session, "client_secret")?)?,
        })
    }

    pub async fn list_subscriptions(&self, provider_customer_id: &str) -> Result<Vec<ProviderCustomerSubscription>> {
        let product_id = self.product_id().await?;
        let params = JsObject::new().with("customer", provider_customer_id).with("status", "all").with("limit", 100);
        let subscriptions = self.stripe()?.send(&Call::get("/v1/subscriptions").params(params)).await?;
        let subscriptions = items(property(&subscriptions, "data")?)?.iter();
        subscriptions
            .filter_map(|subscription| to_customer_subscription(subscription, &product_id).transpose())
            .collect()
    }

    pub async fn read_card(&self, confirmation_token: &str) -> Result<ProviderCard> {
        ensure_confirmation_token(confirmation_token)?;
        let retrieve = Call::get(path_of("confirmation_tokens", confirmation_token));
        let token = self.stripe()?.send(&retrieve).await.map_err(|error| match is_not_found(&error) {
            true => foreign_checkout_error(format!("Confirmation token {confirmation_token} does not exist")),
            false => error,
        })?;
        let preview = token.get("payment_method_preview").filter(|preview| !preview.is_nullish());
        let address = preview.map(|preview| property(property(preview, "billing_details")?, "address")).transpose()?;
        Ok(ProviderCard {
            billing_country: address.and_then(|address| non_empty(address, &["country"])),
            billing_postcode: address.and_then(|address| text_in(address, &["postal_code"])),
            card_country: preview.and_then(|preview| text_in(preview, &["card", "country"])),
        })
    }

    pub async fn pay(&self, request: ProviderPaymentRequest) -> Result<ProviderPaymentResult> {
        let ProviderPaymentRequest { provider_customer_id, sub, billing_country, confirmation_token } = request;
        ensure_confirmation_token(&confirmation_token)?;
        let settings = JsObject::new()
            .with("save_default_payment_method", "on_subscription")
            .with("payment_method_types", vec!["card"]);
        let metadata = JsObject::new()
            .with("sub", sub)
            .with("billing_country", billing_country)
            .with("confirmation_token", confirmation_token.as_str());
        let params = JsObject::new()
            .with("customer", provider_customer_id)
            .with("items", vec![JsObject::new().with("price", Env::new(&self.ctx).stripe_price_id())])
            .with("payment_behavior", "default_incomplete")
            .with("payment_settings", settings)
            .with("metadata", metadata)
            .with("expand", vec!["pending_setup_intent"]);
        let stripe = self.stripe()?;
        let key = create_idempotency_key("pay", &confirmation_token);
        let subscription = stripe.send(&Call::post("/v1/subscriptions").params(params).idempotency_key(key)).await?;
        let subscription_id = text(property(&subscription, "id")?)?;
        let setup_intent = property(&subscription, "pending_setup_intent")?;
        if !is_truthy(Some(setup_intent)) {
            return Err(Error::plain(format!("Stripe subscription {subscription_id} has no card to confirm")));
        }
        let confirm =
            Call::post(format!("{}/confirm", path_of("setup_intents", &text(property(setup_intent, "id")?)?)))
                .params(JsObject::new().with("confirmation_token", confirmation_token.as_str()))
                .idempotency_key(create_idempotency_key("confirm", &confirmation_token));
        match stripe.send(&confirm).await {
            Ok(confirmed) => self.settle(subscription_id, &confirmed).await,
            Err(error) if has_status(&error, |status| status < 500.0) => {
                self.cancel_now(&subscription_id).await?;
                Err(declined(error))
            }
            Err(error) => Err(error),
        }
    }

    pub async fn finish_payment(&self, provider_subscription_id: &str) -> Result<ProviderPaymentResult> {
        let retrieve = Call::get(path_of("subscriptions", provider_subscription_id))
            .params(JsObject::new().with("expand", vec!["pending_setup_intent"]));
        let subscription = self.stripe()?.send(&retrieve).await.map_err(|error| match is_not_found(&error) {
            true => foreign_checkout_error(format!("Subscription {provider_subscription_id} does not exist")),
            false => error,
        })?;
        let id = text(property(&subscription, "id")?)?;
        match subscription.get("pending_setup_intent").filter(|intent| is_truthy(Some(intent))) {
            Some(setup_intent) => self.settle(id, setup_intent).await,
            None => Ok(ProviderPaymentResult::Active { provider_subscription_id: id }),
        }
    }

    pub async fn create_management_url(&self, provider_customer_id: &str, return_url: &str) -> Result<String> {
        let params = JsObject::new().with("customer", provider_customer_id).with("return_url", return_url);
        let session = self.stripe()?.send(&Call::post("/v1/billing_portal/sessions").params(params)).await?;
        text(property(&session, "url")?)
    }

    pub async fn replace_payment_method(
        &self,
        request: ProviderPaymentMethodRequest,
    ) -> Result<ProviderPaymentMethodResult> {
        let ProviderPaymentMethodRequest { provider_customer_id, provider_subscription_id, confirmation_token } =
            request;
        let key = create_idempotency_key("replace", &confirmation_token);
        let params = JsObject::new()
            .with("customer", provider_customer_id.as_str())
            .with("confirm", true)
            .with("confirmation_token", confirmation_token)
            .with("allowed_payment_method_types", vec!["card"])
            .with("usage", "off_session")
            .with("metadata", JsObject::new().with("subscription", provider_subscription_id.as_str()));
        let create = Call::post("/v1/setup_intents").params(params).idempotency_key(key);
        let setup_intent = self.stripe()?.send(&create).await.map_err(declined)?;
        let target = ProviderPaymentMethodTarget { provider_customer_id, provider_subscription_id };
        self.use_payment_method(&setup_intent, &target).await
    }

    #[js(null)]
    pub async fn get_card_setup(&self, setup_intent_id: &str) -> Result<Option<ProviderCardSetup>> {
        let setup_intent = match self.stripe()?.send(&Call::get(path_of("setup_intents", setup_intent_id))).await {
            Err(error) if is_not_found(&error) => return Ok(None),
            outcome => outcome?,
        };
        Ok(Some(ProviderCardSetup {
            provider_customer_id: setup_intent.get("customer").and_then(id_of),
            provider_subscription_id: non_empty(&setup_intent, &["metadata", "subscription"]),
        }))
    }

    pub async fn finish_payment_method(
        &self,
        setup_intent_id: &str,
        target: ProviderPaymentMethodTarget,
    ) -> Result<ProviderPaymentMethodResult> {
        let retrieve = Call::get(path_of("setup_intents", setup_intent_id));
        let setup_intent = self.stripe()?.send(&retrieve).await.map_err(|error| match is_not_found(&error) {
            true => foreign_checkout_error(format!("Card setup {setup_intent_id} does not exist")),
            false => error,
        })?;
        self.use_payment_method(&setup_intent, &target).await
    }

    pub async fn pay_open_invoices(&self, provider_subscription_id: &str) -> Result<()> {
        let stripe = self.stripe()?;
        let params = JsObject::new().with("subscription", provider_subscription_id).with("status", "open");
        let mut invoices = stripe.list(Call::get("/v1/invoices").params(params));
        while let Some(invoice) = invoices.next().await? {
            let pay = Call::post(format!("{}/pay", path_of("invoices", &text(property(&invoice, "id")?)?)));
            stripe.send(&pay).await.map_err(declined)?;
        }
        Ok(())
    }

    pub async fn get_price(&self, provider_price_id: &str) -> Result<ProviderPrice> {
        let price = self.retrieve_price(provider_price_id).await?;
        Ok(ProviderPrice {
            unit_amount_decimal: price_per_megabyte_month(to_number(&unit_amount(&price)?)),
            currency: text(property(&price, "currency")?)?,
        })
    }

    pub async fn get_current_price(
        &self,
        #[js(optional)] provider_price_id: Option<&str>,
    ) -> Result<ProviderCurrentPrice> {
        let price = match provider_price_id {
            Some(id) => self.retrieve_price(id).await?,
            None => self.retrieve_price(&Env::new(&self.ctx).stripe_price_id()).await?,
        };
        let per_terabyte_month = match unit_amount(&price)? {
            JsValue::Number(amount) => number_to_string(amount),
            amount => text(&amount)?,
        };
        Ok(ProviderCurrentPrice { per_terabyte_month, currency: text(property(&price, "currency")?)? })
    }

    pub async fn report_usage(&self, report: ProviderUsageReport) -> Result<()> {
        let meter = self.meter().await?;
        let payload = JsObject::new()
            .with("stripe_customer_id", report.provider_customer_id)
            .with("value", to_terabyte_months(report.megabyte_months));
        let params = JsObject::new()
            .with("event_name", meter.event_name)
            .with("identifier", report.key)
            .with("timestamp", unix_seconds(report.timestamp))
            .with("payload", payload);
        match self.stripe()?.send(&Call::post("/v1/billing/meter_events").params(params)).await {
            Err(error) if !error.message().contains("An event already exists with identifier") => Err(error),
            _ => Ok(()),
        }
    }

    #[js(null)]
    pub async fn get_subscription(&self, provider_subscription_id: &str) -> Result<Option<ProviderSubscription>> {
        let product_id = self.product_id().await?;
        let retrieve = Call::get(path_of("subscriptions", provider_subscription_id))
            .params(JsObject::new().with("expand", vec!["customer"]));
        let subscription = match self.stripe()?.send(&retrieve).await {
            Err(error) if is_not_found(&error) => return Ok(None),
            outcome => outcome?,
        };
        if !is_for_product(&subscription, &product_id) {
            return Ok(None);
        }
        to_provider_subscription(&subscription).map(Some)
    }

    pub async fn get_invoice(&self, provider_invoice_id: &str) -> Result<ProviderInvoice> {
        let invoice = self.stripe()?.send(&Call::get(path_of("invoices", provider_invoice_id))).await?;
        to_provider_invoice(&invoice)
    }

    pub async fn get_recent_invoices(
        &self,
        provider_subscription_id: &str,
        since: JsDate,
    ) -> Result<Vec<ProviderInvoice>> {
        let params = JsObject::new()
            .with("subscription", provider_subscription_id)
            .with("created", JsObject::new().with("gte", unix_seconds(since)))
            .with("limit", 100);
        let stripe = self.stripe()?;
        let mut invoices = stripe.list(Call::get("/v1/invoices").params(params));
        let mut recent = Vec::new();
        while let Some(invoice) = invoices.next().await? {
            recent.push(to_provider_invoice(&invoice)?);
        }
        Ok(recent)
    }

    #[js(null)]
    pub async fn get_payment_failure(&self, provider_subscription_id: &str) -> Result<Option<ProviderPaymentFailure>> {
        let stripe = self.stripe()?;
        let open =
            JsObject::new().with("subscription", provider_subscription_id).with("status", "open").with("limit", 1);
        let invoices = stripe.send(&Call::get("/v1/invoices").params(open)).await?;
        let Some(invoice) = items(property(&invoices, "data")?)?.first() else { return Ok(None) };
        let latest = JsObject::new()
            .with("invoice", property(invoice, "id")?.clone())
            .with("limit", 1)
            .with("expand", vec!["data.payment.payment_intent"]);
        let payments = stripe.send(&Call::get("/v1/invoice_payments").params(latest)).await?;
        let payment = items(property(&payments, "data")?)?.first();
        let intent = payment.map(|payment| property(property(payment, "payment")?, "payment_intent")).transpose()?;
        to_payment_failure(invoice, intent.unwrap_or(&JsValue::Undefined)).map(Some)
    }

    pub async fn cancel(&self, provider_subscription_id: &str) -> Result<()> {
        self.update_subscription(provider_subscription_id, JsObject::new().with("cancel_at_period_end", true)).await
    }

    pub async fn cancel_now(&self, provider_subscription_id: &str) -> Result<()> {
        let cancel = Call::delete(path_of("subscriptions", provider_subscription_id));
        self.stripe()?.send(&cancel).await.map(drop)
    }

    pub async fn cancel_now_and_invoice(&self, provider_subscription_id: &str) -> Result<()> {
        let cancel = Call::delete(path_of("subscriptions", provider_subscription_id))
            .params(JsObject::new().with("invoice_now", true));
        self.stripe()?.send(&cancel).await.map(drop)
    }

    pub async fn reactivate(&self, provider_subscription_id: &str) -> Result<()> {
        self.update_subscription(provider_subscription_id, JsObject::new().with("cancel_at_period_end", false)).await
    }

    pub async fn resend_statement(&self, provider_invoice_id: &str) -> Result<()> {
        let send = Call::post(format!("{}/send", path_of("invoices", provider_invoice_id)));
        self.stripe()?.send(&send).await.map(drop)
    }

    pub fn get_customer_dashboard_url(&self, provider_customer_id: &str) -> String {
        let key = Env::new(&self.ctx).stripe_secret_key();
        let mode = if key.starts_with("sk_test_") || key.starts_with("rk_test_") { "test/" } else { "" };
        format!("https://dashboard.stripe.com/{mode}customers/{}", encode_uri_component(provider_customer_id))
    }

    pub fn parse_event(&self, raw_body: Bytes, headers: JsObject) -> Result<ProviderEvent> {
        let Some(JsValue::String(header)) = headers.get("stripe-signature") else {
            return Err(invalid_provider_event_error("Missing Stripe-Signature header"));
        };
        let secret = || Env::new(&self.ctx).stripe_webhook_secret();
        let event = self.stripe().and_then(|_| construct_event(&raw_body, header, &secret(), self.ctx.now()));
        let event = event.map_err(|error| invalid_provider_event_error(error.message()))?;
        let id = text(property(&event, "id")?)?;
        let subject = subject_of(&event);
        Ok(ProviderEvent {
            id,
            kind: text(property(&event, "type")?)?,
            occurred_at: unix_at(&event, "created")?,
            subscription_id: subject.subscription_id,
            invoice_id: subject.invoice_id,
            problem: subject.problem,
        })
    }

    async fn update_subscription(&self, provider_subscription_id: &str, params: JsObject) -> Result<()> {
        let update = Call::post(path_of("subscriptions", provider_subscription_id)).params(params);
        self.stripe()?.send(&update).await.map(drop)
    }

    async fn use_payment_method(
        &self,
        setup_intent: &JsValue,
        target: &ProviderPaymentMethodTarget,
    ) -> Result<ProviderPaymentMethodResult> {
        let status = text_at(setup_intent, &["status"]).unwrap_or_default();
        let setup_intent_id = text(property(setup_intent, "id")?)?;
        if status == "requires_action"
            && let Some(client_secret) = non_empty(setup_intent, &["client_secret"])
        {
            return Ok(ProviderPaymentMethodResult::RequiresAction { setup_intent_id, client_secret });
        }
        let payment_method_id = setup_intent.get("payment_method").and_then(id_of).filter(|id| !id.is_empty());
        let Some(payment_method_id) = payment_method_id.filter(|_| status == "succeeded") else {
            return Err(card_not_accepted(setup_intent));
        };
        let settings = JsObject::new().with("default_payment_method", payment_method_id.as_str());
        let update = Call::post(path_of("customers", &target.provider_customer_id))
            .params(JsObject::new().with("invoice_settings", settings));
        self.stripe()?.send(&update).await?;
        let params = JsObject::new().with("default_payment_method", payment_method_id);
        self.update_subscription(&target.provider_subscription_id, params).await?;
        Ok(ProviderPaymentMethodResult::Replaced { setup_intent_id })
    }

    async fn settle(&self, provider_subscription_id: String, setup_intent: &JsValue) -> Result<ProviderPaymentResult> {
        match text_at(setup_intent, &["status"]) {
            Some("requires_action") => match non_empty(setup_intent, &["client_secret"]) {
                Some(client_secret) => {
                    Ok(ProviderPaymentResult::RequiresAction { provider_subscription_id, client_secret })
                }
                None => {
                    let id = text(property(setup_intent, "id")?)?;
                    let message = format!("Stripe setup intent {id} needs an action but has no client secret");
                    Err(Error::plain(message))
                }
            },
            Some("succeeded" | "processing") => Ok(ProviderPaymentResult::Active { provider_subscription_id }),
            _ => {
                self.cancel_now(&provider_subscription_id).await?;
                Err(card_not_accepted(setup_intent))
            }
        }
    }

    fn stripe(&self) -> Result<Arc<Stripe>> {
        let mut client = self.client.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(stripe) = &*client {
            return Ok(stripe.clone());
        }
        let stripe = Arc::new(Stripe::new(self.ctx.clone(), Env::new(&self.ctx).stripe_secret_key())?);
        *client = Some(stripe.clone());
        Ok(stripe)
    }

    async fn retrieve_price(&self, provider_price_id: &str) -> Result<JsValue> {
        let retrieve =
            Call::get(path_of("prices", provider_price_id)).params(JsObject::new().with("expand", vec!["product"]));
        let price = self.stripe()?.send(&retrieve).await?;
        if property(property(&price, "product")?, "unit_label")?.as_str() != Some(PRICE_UNIT) {
            return Err(Error::plain(format!("Stripe price {provider_price_id} is not per {PRICE_UNIT}")));
        }
        Ok(price)
    }

    async fn configured_price(&self) -> Result<Arc<JsValue>> {
        let repository = self.clone();
        let load = async move {
            let price = repository.retrieve_price(&Env::new(&repository.ctx).stripe_price_id()).await;
            forget_on_failure(&repository.configured_price, price.map(Arc::new))
        };
        remember(&self.configured_price, load).await
    }

    async fn product_id(&self) -> Result<String> {
        text(property(property(&*self.configured_price().await?, "product")?, "id")?)
    }

    async fn meter(&self) -> Result<Meter> {
        let repository = self.clone();
        let load = async move { forget_on_failure(&repository.meter, repository.load_meter().await) };
        remember(&self.meter, load).await
    }

    async fn load_meter(&self) -> Result<Meter> {
        let price = self.configured_price().await?;
        let Some(meter_id) = non_empty(&price, &["recurring", "meter"]) else {
            let price_id = Env::new(&self.ctx).stripe_price_id();
            return Err(Error::plain(format!("Stripe price {price_id} is not metered")));
        };
        let meter = self.stripe()?.send(&Call::get(path_of("billing/meters", &meter_id))).await?;
        let formula = property(property(&meter, "default_aggregation")?, "formula")?.as_str().unwrap_or("undefined");
        if formula != "last" {
            let id = text(property(&meter, "id")?)?;
            let problem = format!("Stripe meter {id} aggregates with \"{formula}\"; usage reports need \"last\"");
            return Err(Error::plain(problem));
        }
        Ok(Meter { event_name: text(property(&meter, "event_name")?)? })
    }
}

fn remember<T: Clone>(
    memory: &Remembered<T>,
    load: impl Future<Output = Result<T>> + Send + 'static,
) -> Shared<BoxFuture<'static, Result<T>>> {
    memory.lock().unwrap_or_else(PoisonError::into_inner).get_or_insert_with(|| load.boxed().shared()).clone()
}

fn forget_on_failure<T: Clone>(memory: &Remembered<T>, outcome: Result<T>) -> Result<T> {
    if outcome.is_err() {
        *memory.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }
    outcome
}

fn has_status(error: &Error, is_expected: impl Fn(f64) -> bool) -> bool {
    let status = error.fields().get("statusCode").and_then(JsValue::as_f64);
    error.is_instance_of(STRIPE_ERROR) && status.is_some_and(is_expected)
}

fn declined(error: Error) -> Error {
    if error.is(STRIPE_CARD_ERROR) { payment_declined_error(decline_reason(&error)) } else { error }
}

fn card_not_accepted(setup_intent: &JsValue) -> Error {
    let reason = non_empty(setup_intent, &["last_setup_error", "message"]);
    payment_declined_error(reason.unwrap_or_else(|| CARD_NOT_ACCEPTED.to_owned()))
}

fn text(value: &JsValue) -> Result<String> {
    String::from_js(value.clone())
}

fn text_in(value: &JsValue, path: &[&str]) -> Option<String> {
    text_at(value, path).map(str::to_owned)
}

fn non_empty(value: &JsValue, path: &[&str]) -> Option<String> {
    text_in(value, path).filter(|text| !text.is_empty())
}

fn number(value: &JsValue) -> Result<f64> {
    f64::from_js(value.clone())
}

fn items(value: &JsValue) -> Result<&[JsValue]> {
    value.as_array().ok_or_else(|| Error::type_error("Stripe answered without a list of items"))
}

fn unix_at(value: &JsValue, key: &str) -> Result<JsDate> {
    from_unix(property(value, key)?.as_f64().unwrap_or(f64::NAN))
}

fn optional_unix_at(value: &JsValue, key: &str) -> Result<Option<JsDate>> {
    if is_truthy(value.get(key)) { unix_at(value, key).map(Some) } else { Ok(None) }
}

fn unix_seconds(date: JsDate) -> f64 {
    date.millis().div_euclid(1000) as f64
}

fn unit_amount(price: &JsValue) -> Result<JsValue> {
    let amounts = [price.get("unit_amount_decimal"), price.get("unit_amount")];
    let amount = amounts.into_iter().flatten().find(|amount| !amount.is_nullish());
    amount.map_or(Ok(0.into()), decimal)
}

fn to_customer_subscription(subscription: &JsValue, product_id: &str) -> Result<Option<ProviderCustomerSubscription>> {
    let Some(state) = customer_subscription_state(&subscription_status(subscription)) else { return Ok(None) };
    if !is_for_product(subscription, product_id) {
        return Ok(None);
    }
    Ok(Some(ProviderCustomerSubscription {
        provider_subscription_id: text(property(subscription, "id")?)?,
        state,
        created_at: unix_at(subscription, "created")?,
        confirmation_token: non_empty(subscription, &["metadata", "confirmation_token"]),
        billing_country: non_empty(subscription, &["metadata", "billing_country"]),
    }))
}

fn to_provider_subscription(subscription: &JsValue) -> Result<ProviderSubscription> {
    let item = at(subscription, &["items", "data"]).and_then(JsValue::as_array).and_then(<[_]>::first);
    let item = item.unwrap_or(&JsValue::Undefined);
    let current_period_end = unix_at(item, "current_period_end")?;
    let billing_country = non_empty(subscription, &["metadata", "billing_country"]);
    let route = if billing_country.is_some() { BillingRoute::SelfManaged } else { BillingRoute::ProviderMerchant };
    let mapped = to_billing_status(&subscription_status(subscription))?;
    let ends_with_period = is_truthy(subscription.get("cancel_at_period_end"));
    let cancel_at = optional_unix_at(subscription, "cancel_at")?;
    Ok(ProviderSubscription {
        provider_subscription_id: text(property(subscription, "id")?)?,
        provider_price_id: text(property(property(item, "price")?, "id")?)?,
        provider_customer_id: text(property(property(subscription, "customer")?, "id")?)?,
        sub: metadata_sub_of(subscription),
        route,
        status: mapped.status,
        inactive_reason: mapped.inactive_reason,
        payment_failing: mapped.payment_failing,
        currency: text(property(subscription, "currency")?)?,
        started_at: unix_at(subscription, "start_date")?,
        current_period_start: unix_at(item, "current_period_start")?,
        current_period_end,
        cancel_at: cancel_at.or(ends_with_period.then_some(current_period_end)),
        ended_at: optional_unix_at(subscription, "ended_at")?,
        billing_country,
    })
}

fn to_payment_failure(invoice: &JsValue, intent: &JsValue) -> Result<ProviderPaymentFailure> {
    let error = intent.get("last_payment_error");
    let card = error.and_then(|error| at(error, &["payment_method", "card"])).filter(|card| is_truthy(Some(card)));
    let to_card = |card: &JsValue| {
        let (brand, last4) = (text(property(card, "brand")?)?, text(property(card, "last4")?)?);
        Ok(ProviderPaymentFailureCard { brand, last4 })
    };
    Ok(ProviderPaymentFailure {
        amount_due: number(property(invoice, "amount_remaining")?)?,
        currency: text(property(invoice, "currency")?)?,
        payment_url: text_in(invoice, &["hosted_invoice_url"]),
        card: card.map(to_card).transpose()?,
        reason: error.and_then(|error| text_in(error, &["message"])),
        needs_authentication: text_at(intent, &["status"]) == Some("requires_action")
            || error.and_then(|error| text_at(error, &["code"])) == Some("authentication_required"),
    })
}

fn to_provider_invoice(invoice: &JsValue) -> Result<ProviderInvoice> {
    let lines = items(property(property(invoice, "lines")?, "data")?)?;
    let is_metered = |line: &&JsValue| text_at(line, &["parent", "type"]) == Some("subscription_item_details");
    let metered_line = lines.iter().find(is_metered);
    let period = metered_line.map(|line| property(line, "period")).transpose()?;
    let bound = |key: &str, fallback: &str| {
        let seconds = period.map(|period| property(period, key)).transpose()?.filter(|bound| !bound.is_nullish());
        from_unix(to_number(seconds.map_or_else(|| property(invoice, fallback), Ok)?))
    };
    let quantity = |key: &str| metered_line.and_then(|line| line.get(key)).filter(|quantity| !quantity.is_nullish());
    let quantity = quantity("quantity_decimal").or_else(|| quantity("quantity"));
    let taxes = invoice.get("total_taxes").and_then(JsValue::as_array).unwrap_or_default();
    Ok(ProviderInvoice {
        provider_invoice_id: text(property(invoice, "id")?)?,
        provider_subscription_id: text_in(invoice, &["parent", "subscription_details", "subscription"]),
        status: text_in(invoice, &["status"]).unwrap_or_else(|| "draft".to_owned()),
        period_start: bound("start", "period_start")?,
        period_end: bound("end", "period_end")?,
        megabyte_months: to_megabyte_months(&quantity.map_or(Ok(0.into()), decimal)?),
        subtotal: number(property(invoice, "subtotal")?)?,
        tax: taxes.iter().try_fold(0.0, |sum, tax| Ok::<_, Error>(sum + number(property(tax, "amount")?)?))?,
        total: number(property(invoice, "total")?)?,
        currency: text(property(invoice, "currency")?)?,
        document_url: text_in(invoice, &["invoice_pdf"]),
        paid_at: optional_unix_at(property(invoice, "status_transitions")?, "paid_at")?,
    })
}
