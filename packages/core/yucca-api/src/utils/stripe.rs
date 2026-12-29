use component::{Error, Model, Result, js_function};
use js_compat::{JsDate, JsObject, JsValue, number_to_string};
use sha2::{Digest, Sha256};

use crate::repositories::billing_provider::{
    CustomerSubscriptionState, ProviderCheckoutRequest, foreign_checkout_error,
};
use crate::schema::enums::{BillingInactiveReason, BillingStatus};
use crate::utils::js::{at, date, is_truthy, text_at};

#[derive(Clone, Copy, Debug, Model, PartialEq)]
pub struct MappedStatus {
    pub status: BillingStatus,
    pub inactive_reason: Option<BillingInactiveReason>,
    pub payment_failing: bool,
}

#[derive(Clone, Debug, Default, Model, PartialEq)]
pub struct EventSubject {
    pub subscription_id: Option<String>,
    pub invoice_id: Option<String>,
    pub problem: Option<String>,
}

pub fn customer_subscription_state(stripe_status: &str) -> Option<CustomerSubscriptionState> {
    match stripe_status {
        "active" | "trialing" | "past_due" => Some(CustomerSubscriptionState::Entitling),
        "incomplete" => Some(CustomerSubscriptionState::Incomplete),
        _ => None,
    }
}

#[js_function]
pub fn subscription_status(subscription: &JsValue) -> String {
    let status = text_at(subscription, &["status"]).unwrap_or_default();
    let is_pending = status == "active" && is_truthy(subscription.get("pending_setup_intent"));
    if is_pending { "incomplete" } else { status }.to_owned()
}

#[js_function]
pub fn to_billing_status(stripe_status: &str) -> Result<MappedStatus> {
    use BillingInactiveReason::{Cancelled, PaymentFailed};
    use BillingStatus::{Active, Inactive, New};
    let (status, inactive_reason, payment_failing) = match stripe_status {
        "incomplete" => (New, None, false),
        "incomplete_expired" | "canceled" => (Inactive, Some(Cancelled), false),
        "trialing" | "active" => (Active, None, false),
        "past_due" => (Active, None, true),
        "unpaid" => (Inactive, Some(PaymentFailed), true),
        "paused" => (Inactive, Some(PaymentFailed), false),
        _ => return Err(Error::plain(format!("Unknown Stripe subscription status \"{stripe_status}\""))),
    };
    Ok(MappedStatus { status, inactive_reason, payment_failing })
}

#[js_function]
pub fn from_unix(seconds: f64) -> Result<JsDate> {
    date(seconds * 1000.0)
}

#[js_function]
pub fn decline_reason(error: &Error) -> String {
    let message = error.fields().get("raw").and_then(|raw| text_at(raw, &["message"]));
    let message = message.filter(|message| !message.is_empty());
    message.unwrap_or("The card was not accepted. Try another card.").to_owned()
}

#[js_function]
pub fn is_not_found(error: &Error) -> bool {
    let status = error.fields().get("statusCode").and_then(JsValue::as_f64);
    error.is_instance_of("StripeError") && status == Some(404.0)
}

#[js_function]
pub fn ensure_confirmation_token(confirmation_token: &str) -> Result<()> {
    if confirmation_token.starts_with("ctoken_") {
        Ok(())
    } else {
        Err(foreign_checkout_error("Not a confirmation token"))
    }
}

#[js_function]
#[js(null)]
pub fn metadata_sub_of(subscription: &JsValue) -> Option<String> {
    let sub_at = |path: &[&str]| text_at(subscription, path).filter(|sub| !sub.is_empty()).map(str::to_owned);
    sub_at(&["metadata", "sub"]).or_else(|| sub_at(&["customer", "metadata", "sub"]))
}

#[js_function]
pub fn create_idempotency_key(action: &str, identifier: &str) -> String {
    format!("{action}-{}", hex::encode(Sha256::digest(identifier)))
}

#[js_function]
pub fn checkout_session_params(request: &ProviderCheckoutRequest, price_id: &str) -> JsObject {
    let ProviderCheckoutRequest { provider_customer_id, sub, country, return_url } = request;
    let metadata = || JsObject::new().with("sub", sub.as_str());
    JsObject::new()
        .with("mode", "subscription")
        .with("ui_mode", "hosted_page")
        .with("managed_payments", JsObject::new().with("enabled", true))
        .with("line_items", vec![JsObject::new().with("price", price_id)])
        .with("customer", provider_customer_id.as_str())
        .with("client_reference_id", sub.as_str())
        .with("metadata", metadata())
        .with("subscription_data", JsObject::new().with("metadata", metadata()))
        .with("success_url", format!("{return_url}?session_id={{CHECKOUT_SESSION_ID}}"))
        .with("cancel_url", format!("{return_url}?country={country}"))
}

#[js_function]
#[js(null)]
pub fn id_of(reference: &JsValue) -> Option<String> {
    reference.as_str().or_else(|| text_at(reference, &["id"])).map(str::to_owned)
}

fn id_at(value: &JsValue, path: &[&str]) -> Option<String> {
    at(value, path).and_then(id_of)
}

#[js_function]
pub fn is_for_product(subscription: &JsValue, product_id: &str) -> bool {
    let items = at(subscription, &["items", "data"]).and_then(JsValue::as_array).unwrap_or_default();
    items.iter().any(|item| id_at(item, &["price", "product"]).as_deref() == Some(product_id))
}

fn finalization_problem(invoice: &JsValue, id: &str) -> Option<String> {
    let error = invoice.get("last_finalization_error").filter(|error| is_truthy(Some(error)))?;
    let message = error.get("message").map_or_else(|| "undefined".to_owned(), interpolated);
    Some(format!("Invoice {id} could not be finalized, so it is not being charged: {message}"))
}

fn interpolated(value: &JsValue) -> String {
    match value {
        JsValue::String(text) => text.clone(),
        JsValue::Number(number) => number_to_string(*number),
        JsValue::Null => "null".to_owned(),
        _ => "undefined".to_owned(),
    }
}

#[js_function]
pub fn subject_of(event: &JsValue) -> EventSubject {
    const INVOICE_SUBSCRIPTION: [&str; 3] = ["parent", "subscription_details", "subscription"];
    let kind = text_at(event, &["type"]).unwrap_or_default();
    let Some(object) = at(event, &["data", "object"]) else {
        return EventSubject::default();
    };
    match kind {
        "customer.subscription.created" | "customer.subscription.updated" | "customer.subscription.deleted" => {
            EventSubject { subscription_id: text_at(object, &["id"]).map(str::to_owned), ..EventSubject::default() }
        }
        "checkout.session.completed" => {
            EventSubject { subscription_id: id_at(object, &["subscription"]), ..EventSubject::default() }
        }
        "invoice.created"
        | "invoice.updated"
        | "invoice.finalized"
        | "invoice.finalization_failed"
        | "invoice.paid"
        | "invoice.payment_failed"
        | "invoice.payment_action_required"
        | "invoice.marked_uncollectible"
        | "invoice.voided" => {
            let id = text_at(object, &["id"]);
            EventSubject {
                subscription_id: id_at(object, &INVOICE_SUBSCRIPTION),
                invoice_id: id.map(str::to_owned),
                problem: finalization_problem(object, id.unwrap_or("undefined")),
            }
        }
        "invoice.deleted" => {
            EventSubject { subscription_id: id_at(object, &INVOICE_SUBSCRIPTION), ..EventSubject::default() }
        }
        _ => EventSubject::default(),
    }
}
