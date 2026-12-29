use component::{Model, Rest, Result, js_function};
use http_server::schema::Zod;
use js_compat::JsValue;

use crate::utils::js::parse_with;

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailTokenQueryDto {
    #[zod(.min(1).max(1024))]
    pub token: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct EmailSubscriptionDto {
    pub email: String,
    #[zod(.describe("Whether marketing email reaches this address"))]
    pub subscribed: bool,
    #[zod(.describe("Email to this address bounced, so nothing is sent to it"))]
    pub bounced: bool,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct ResendBounce {
    #[model(rename = "type", optional)]
    pub kind: Option<String>,
    #[model(optional)]
    pub message: Option<String>,
}

#[derive(Clone, Debug, Default, Model, Zod)]
#[zod(unnamed, .loose())]
pub struct ResendWebhookData {
    #[model(optional)]
    pub to: Option<Vec<String>>,
    #[model(optional)]
    pub bounce: Option<ResendBounce>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Zod)]
#[zod(unnamed)]
pub struct ResendWebhookEvent {
    #[model(rename = "type")]
    pub kind: String,
    #[model(optional)]
    pub data: Option<ResendWebhookData>,
}

#[js_function]
pub fn parse_resend_webhook_event(value: JsValue) -> Result<ResendWebhookEvent> {
    parse_with(&ResendWebhookEvent::schema(), value)
}
