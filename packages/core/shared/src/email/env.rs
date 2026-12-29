use component::{EnvSource, Result};
use js_compat::{JsObject, JsValue};

use crate::zod::{DefaultValue, Fields, NumberCheck, Schema};

const VARIABLES: Fields = &[
    ("RESEND_API_URL", Schema::Default(&Schema::Url, DefaultValue::Text("https://api.resend.com"))),
    ("RESEND_API_KEY", Schema::Optional(&Schema::String(&[]))),
    (
        "EMAIL_FROM_ADDRESS",
        Schema::Default(&Schema::String(&[]), DefaultValue::Text("FUTO Backups <noreply@backups.futo.cloud>")),
    ),
    (
        "RESEND_MIN_REQUEST_INTERVAL_MS",
        Schema::Default(
            &Schema::CoercedNumber(&[NumberCheck::Int, NumberCheck::Min(0.0)]),
            DefaultValue::Number(500.0),
        ),
    ),
];

#[derive(Clone, Debug, PartialEq)]
pub struct EmailEnv {
    pub resend_api_url: String,
    pub resend_api_key: Option<String>,
    pub email_from_address: String,
    pub resend_min_request_interval_ms: f64,
}

impl EmailEnv {
    pub fn from_source(source: &dyn EnvSource) -> Result<Self> {
        let given: JsObject = VARIABLES
            .iter()
            .map(|(name, _)| (*name, source.get(name)))
            .filter(|(_, value)| !value.is_undefined())
            .collect();
        let parsed = Schema::Object(&[VARIABLES]).parse(&given.into())?;
        let text = |name: &str| parsed.get(name).and_then(JsValue::as_str).map(str::to_owned);
        Ok(Self {
            resend_api_url: text("RESEND_API_URL").unwrap_or_default(),
            resend_api_key: text("RESEND_API_KEY"),
            email_from_address: text("EMAIL_FROM_ADDRESS").unwrap_or_default(),
            resend_min_request_interval_ms: parsed
                .get("RESEND_MIN_REQUEST_INTERVAL_MS")
                .and_then(JsValue::as_f64)
                .unwrap_or_default(),
        })
    }
}
