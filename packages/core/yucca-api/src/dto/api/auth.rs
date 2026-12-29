use backups_shared::connections::CONNECTION_TYPES;
use component::{Model, Rest};
use http_server::schema::{Schema, Zod, array, boolean, number, object, record, single_line_text, string};
use js_compat::JsObject;

use crate::enums::{ApiTokenScope, DeviceFlowEventType, DeviceFlowFailureReason, DeviceFlowPollStatus};

pub fn device_connection_name() -> Schema {
    single_line_text().max(255)
}

fn deprecated(id: &str) -> JsObject {
    JsObject::new().with("id", id).with("deprecated", true)
}

#[derive(Clone, Debug, Model, Zod)]
pub struct AuthDto {
    pub id: String,
    pub name: String,
    pub email: String,
    #[zod(.describe("Null when authenticated with an API token"))]
    pub session_id: Option<String>,
    #[zod(.describe("Null when authenticated with a session"))]
    pub api_token_id: Option<String>,
    #[zod(array(ApiTokenScope::schema())
        .nullable()
        .describe("What the API token may do; null for a session, which may do anything"))]
    pub scopes: Option<Vec<String>>,
    pub connection_id: Option<String>,
    #[zod(record(string(), boolean()))]
    pub features: JsObject,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed, .meta(deprecated("DeviceFlowEventDto")))]
pub struct DeviceFlowEventDto {
    #[model(rename = "type")]
    #[zod(.meta(deprecated("DeviceFlowEventType")))]
    pub kind: DeviceFlowEventType,
    #[model(optional)]
    pub user_code: Option<String>,
    #[model(optional)]
    pub verification_uri: Option<String>,
    #[model(optional)]
    pub access_token: Option<String>,
    #[model(optional)]
    pub user_id: Option<String>,
    #[model(optional)]
    pub reason: Option<DeviceFlowFailureReason>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DeviceFlowStartDto {
    #[zod(.describe("Device verification code"))]
    pub device_code: String,
    #[zod(.describe("End-user verification code"))]
    pub user_code: String,
    #[zod(.describe("End-user verification URI"))]
    pub verification_uri: String,
    #[model(undefined)]
    #[zod(string().optional().describe("Verification URI including the user code"))]
    pub verification_uri_complete: Option<String>,
    #[zod(.integer().describe("Seconds until the device code expires"))]
    pub expires_in: f64,
    #[model(undefined)]
    #[zod(number().integer().optional().describe("Minimum seconds between polls"))]
    pub interval: Option<f64>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DeviceFlowIdentityPollRequestDto {
    #[zod(.min(1).describe("Device verification code"))]
    pub device_code: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct DeviceFlowPollRequestDto {
    #[zod(.min(1).describe("Device verification code"))]
    pub device_code: String,
    #[model(optional)]
    #[zod(.describe(&CONNECTION_TYPES.join(" | ")))]
    pub connection_type: Option<String>,
    #[model(optional)]
    #[zod(device_connection_name().optional().describe("Instance name, e.g. a hostname"))]
    pub connection_name: Option<String>,
}

fn poll_schema() -> Schema {
    let status = JsObject::new().with("id", "DeviceFlowPollStatus").with("description", "Poll status");
    object([
        ("status", DeviceFlowPollStatus::schema().meta(status)),
        ("accessToken", string().optional().describe("Device session token")),
        ("userId", string().optional().describe("Authenticated user ID")),
        ("reason", DeviceFlowFailureReason::schema().optional().describe("Failure reason")),
    ])
}

/// The service builds its fields in this order; the response has them in the order of the schema.
#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(schema = poll_schema())]
pub struct DeviceFlowPollDto {
    pub status: DeviceFlowPollStatus,
    #[model(optional)]
    pub user_id: Option<String>,
    #[model(optional)]
    pub access_token: Option<String>,
    #[model(optional)]
    pub reason: Option<DeviceFlowFailureReason>,
}
