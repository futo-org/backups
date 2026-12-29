use component::{Error, Model};
use js_compat::JsDate;

pub use super::billing_provider_stripe::BillingProviderStripeRepository as BillingProviderRepository;
use crate::schema::enums::{BillingInactiveReason, BillingRoute, BillingStatus};

pub const INVALID_PROVIDER_EVENT_ERROR: &str = "InvalidProviderEventError";
pub const FOREIGN_CHECKOUT_ERROR: &str = "ForeignCheckoutError";
pub const PAYMENT_DECLINED_ERROR: &str = "PaymentDeclinedError";

fn provider_error(class: &'static str, message: impl Into<String>) -> Error {
    Error::new(class, message).with_name("Error").with_parents(["Error"])
}

pub fn invalid_provider_event_error(message: impl Into<String>) -> Error {
    provider_error(INVALID_PROVIDER_EVENT_ERROR, message)
}

pub fn foreign_checkout_error(message: impl Into<String>) -> Error {
    provider_error(FOREIGN_CHECKOUT_ERROR, message)
}

pub fn payment_declined_error(message: impl Into<String>) -> Error {
    provider_error(PAYMENT_DECLINED_ERROR, message)
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderCustomerRequest {
    pub sub: String,
    pub email: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderCheckoutRequest {
    pub provider_customer_id: String,
    pub sub: String,
    pub country: String,
    pub return_url: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderCheckout {
    pub id: String,
    pub url: String,
    pub expires_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderPaymentForm {
    pub publishable_key: String,
    pub customer_session_client_secret: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderPaymentRequest {
    pub provider_customer_id: String,
    pub sub: String,
    pub billing_country: String,
    pub confirmation_token: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
#[model(tag = "status", rename_all = "snake_case")]
pub enum ProviderPaymentResult {
    Active { provider_subscription_id: String },
    RequiresAction { provider_subscription_id: String, client_secret: String },
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderPaymentMethodTarget {
    pub provider_customer_id: String,
    pub provider_subscription_id: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderPaymentMethodRequest {
    pub provider_customer_id: String,
    pub provider_subscription_id: String,
    pub confirmation_token: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderCardSetup {
    pub provider_customer_id: Option<String>,
    pub provider_subscription_id: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq)]
#[model(tag = "status", rename_all = "snake_case")]
pub enum ProviderPaymentMethodResult {
    Replaced { setup_intent_id: String },
    RequiresAction { setup_intent_id: String, client_secret: String },
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub enum CustomerSubscriptionState {
    Entitling,
    Incomplete,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderCustomerSubscription {
    pub provider_subscription_id: String,
    pub state: CustomerSubscriptionState,
    pub created_at: JsDate,
    pub confirmation_token: Option<String>,
    pub billing_country: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderCard {
    pub billing_country: Option<String>,
    pub billing_postcode: Option<String>,
    pub card_country: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderPrice {
    pub unit_amount_decimal: String,
    pub currency: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderCurrentPrice {
    pub per_terabyte_month: String,
    pub currency: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderSubscription {
    pub provider_subscription_id: String,
    pub provider_price_id: String,
    pub provider_customer_id: String,
    pub sub: Option<String>,
    pub route: BillingRoute,
    pub status: BillingStatus,
    pub inactive_reason: Option<BillingInactiveReason>,
    pub payment_failing: bool,
    pub currency: String,
    pub started_at: JsDate,
    pub current_period_start: JsDate,
    pub current_period_end: JsDate,
    pub cancel_at: Option<JsDate>,
    pub ended_at: Option<JsDate>,
    pub billing_country: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderInvoice {
    pub provider_invoice_id: String,
    pub provider_subscription_id: Option<String>,
    pub status: String,
    pub period_start: JsDate,
    pub period_end: JsDate,
    pub megabyte_months: f64,
    pub subtotal: f64,
    pub tax: f64,
    pub total: f64,
    pub currency: String,
    pub document_url: Option<String>,
    pub paid_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderPaymentFailureCard {
    pub brand: String,
    pub last4: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderPaymentFailure {
    pub amount_due: f64,
    pub currency: String,
    pub payment_url: Option<String>,
    pub card: Option<ProviderPaymentFailureCard>,
    pub reason: Option<String>,
    pub needs_authentication: bool,
}

#[derive(Clone, Copy, Debug, Model, PartialEq)]
pub struct ProviderUsageLimits {
    pub max_event_age_days: f64,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderUsageReport {
    pub provider_customer_id: String,
    pub key: String,
    pub megabyte_months: f64,
    pub timestamp: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct ProviderEvent {
    pub id: String,
    #[model(rename = "type")]
    pub kind: String,
    pub occurred_at: JsDate,
    pub subscription_id: Option<String>,
    pub invoice_id: Option<String>,
    pub problem: Option<String>,
}
