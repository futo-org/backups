pub mod admin;
pub mod api;
mod setting;
pub mod worker;

use std::sync::Arc;

use backups_shared::email::EmailEnv;
use component::{EnvSource, Model, Result, js_function};
use http_server::schema::{
    Refinement, Schema, ZodError, boolean, coerce_number, enumeration, iso_date, literal, object, string, union, url,
};
use js_compat::{JsDate, JsObject, JsValue, Zone, parse_date, trim, utf16};

use crate::utils::country::{current_region_code, is_checkout_country};
use crate::utils::js::{from_zod_error, is_truthy};

pub use admin::AdminEnv;
pub use api::ApiEnv;
pub use worker::WorkerEnv;

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub enum NodeEnv {
    Development,
    Production,
    Test,
    Provision,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Api,
    Admin,
    Worker,
}

setting::variables! {
    Env {
        node_env: NodeEnv = "NODE_ENV",
        postgres_host: String = "POSTGRES_HOST",
        postgres_port: f64 = "POSTGRES_PORT",
        postgres_username: String = "POSTGRES_USERNAME",
        postgres_password: String = "POSTGRES_PASSWORD",
        postgres_database: String = "POSTGRES_DATABASE",
        topology_file: String = "TOPOLOGY_FILE",
        legacy_site_code: String = "LEGACY_SITE_CODE",
        legacy_storage_cluster_code: String = "LEGACY_STORAGE_CLUSTER_CODE",
        discord_invite_recycling_enabled: bool = "DISCORD_INVITE_RECYCLING_ENABLED",
        web_base_url: String = "WEB_BASE_URL",
        email_unsubscribe_secret: String = "EMAIL_UNSUBSCRIBE_SECRET",
        email_postal_address: String = "EMAIL_POSTAL_ADDRESS",
        stripe_secret_key: String = "STRIPE_SECRET_KEY",
        stripe_webhook_secret: String = "STRIPE_WEBHOOK_SECRET",
        stripe_price_id: String = "STRIPE_PRICE_ID",
        stripe_publishable_key: String = "STRIPE_PUBLISHABLE_KEY",
        billing_return_url: String = "BILLING_RETURN_URL",
        billing_self_managed_countries: Vec<String> = "BILLING_SELF_MANAGED_COUNTRIES",
        billing_refused_countries: Vec<String> = "BILLING_REFUSED_COUNTRIES",
        billing_starts_at: Option<JsDate> = "BILLING_STARTS_AT",
        billing_minimum_megabyte_months: f64 = "BILLING_MINIMUM_MEGABYTE_MONTHS",
        billing_minimum_megabyte_months_charge: Option<f64> = "BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE",
        billing_minimum_charge: f64 = "BILLING_MINIMUM_CHARGE",
        billing_max_carried_periods: f64 = "BILLING_MAX_CARRIED_PERIODS",
    }
}

pub struct ParsedEnv {
    settings: JsObject,
    process: Arc<dyn EnvSource>,
}

impl ParsedEnv {
    /// Of several wrong settings, those of the module that the original loads first are reported.
    pub fn load(role: Role, process: Arc<dyn EnvSource>) -> Result<Self> {
        let source = &*process;
        let shared = || read(&[env_schema()], source);
        let of_role = || match role {
            Role::Api => read(&api::schemas(), source),
            Role::Admin => read(&admin::schemas(), source),
            Role::Worker => read(&[worker::schema()], source),
        };
        let settings = if role == Role::Worker {
            let mut settings = of_role()?;
            EmailEnv::from_source(source)?;
            settings.extend(shared()?);
            settings
        } else {
            let mut settings = shared()?;
            settings.extend(of_role()?);
            EmailEnv::from_source(source)?;
            settings
        };
        Ok(Self { settings, process })
    }

    pub fn load_shared(process: Arc<dyn EnvSource>) -> Result<Self> {
        Ok(Self { settings: read(&[env_schema()], &*process)?, process })
    }
}

impl EnvSource for ParsedEnv {
    fn get(&self, name: &str) -> JsValue {
        self.settings.get(name).cloned().unwrap_or_else(|| self.process.get(name))
    }
}

fn read(schemas: &[Schema], process: &dyn EnvSource) -> Result<JsObject> {
    let names = schemas.iter().flat_map(Schema::shape).map(|(name, _)| name);
    let given = names.map(|name| (name.to_string(), process.get(&name))).filter(|(_, value)| !value.is_undefined());
    parse_all(schemas, &given.collect::<JsObject>().into())
}

/// `left.and(right)`: each schema reads the whole input, and the issues of all are reported together.
fn parse_all(schemas: &[Schema], input: &JsValue) -> Result<JsObject> {
    let mut settings = JsObject::new();
    let mut issues = Vec::new();
    for schema in schemas {
        match schema.parse(input.clone()) {
            Ok(JsValue::Object(parsed)) => settings.extend(parsed),
            Ok(_) => {}
            Err(error) => issues.extend_from_slice(error.issues()),
        }
    }
    if issues.is_empty() { Ok(settings) } else { Err(from_zod_error(&ZodError::Issues(issues.into()))) }
}

fn country_codes(list: &str) -> Vec<String> {
    let codes = list.split(',').map(|code| utf16::to_upper_case(trim(code)));
    codes.filter(|code| !code.is_empty()).collect()
}

fn is_known_country(code: &JsValue) -> bool {
    let code = code.as_str().unwrap_or_default();
    let is_two_letters = code.len() == 2 && code.bytes().all(|byte| byte.is_ascii_uppercase());
    is_two_letters && current_region_code(code).and_then(|current| is_checkout_country(&current)).unwrap_or(false)
}

fn current_code(code: &JsValue) -> JsValue {
    code.as_str().and_then(|code| current_region_code(code).ok()).into()
}

fn country_list() -> Schema {
    string()
        .transform(|list| country_codes(list.as_str().unwrap_or_default()).into())
        .refine(|codes| codes.as_array().unwrap_or_default().iter().all(is_known_country))
        .error("Every entry must be a known two-letter country code")
        .transform(|codes| codes.as_array().unwrap_or_default().iter().map(current_code).collect::<Vec<_>>().into())
}

fn duration(fallback: &str) -> Schema {
    string()
        .regex(r"^\d+\s*(ms|s|m|h|d|w|y)$", "i")
        .error("Expected a duration like \"1d\", \"30m\", \"3600s\"")
        .default(fallback)
}

/// Adding zero turns `-0` into `0`, as `Duration.toMillis()` does.
fn millis_per(unit: f64) -> impl Fn(JsValue) -> JsValue {
    move |amount| (amount.as_f64().unwrap_or(f64::NAN) * unit + 0.0).into()
}

fn href(url: JsValue) -> JsValue {
    match url.as_str().map(js_compat::urls::JsUrl::parse) {
        Some(Ok(parsed)) => parsed.href().into(),
        _ => url,
    }
}

fn jwt_keys_schema() -> Schema {
    object([("JWT_PRIVATE_KEY", string().optional()), ("JWT_HYBRID_PRIVATE_KEY", string().optional())])
        .refine(|keys| is_truthy(keys.get("JWT_PRIVATE_KEY")) || is_truthy(keys.get("JWT_HYBRID_PRIVATE_KEY")))
        .error("JWT_PRIVATE_KEY or JWT_HYBRID_PRIVATE_KEY is required")
        .error_path(["JWT_HYBRID_PRIVATE_KEY"])
}

fn optional_setting(pattern: &str, message: &str) -> Schema {
    string().regex(pattern, "").error(message).or(literal("")).default("")
}

fn start_of_day(day: &JsValue) -> Option<JsDate> {
    let day = day.as_str().filter(|day| !day.is_empty())?;
    parse_date(&format!("{day}T00:00:00Z"), &Zone::utc())
}

fn count(fallback: f64) -> Schema {
    coerce_number().integer().min(0).default(fallback)
}

fn require_billing_settings(settings: &JsValue, context: &mut Refinement) {
    let has_stripe = is_truthy(settings.get("STRIPE_SECRET_KEY"));
    let has_card_form = settings
        .get("BILLING_SELF_MANAGED_COUNTRIES")
        .and_then(JsValue::as_array)
        .is_some_and(|countries| !countries.is_empty());
    let required = [
        ("STRIPE_SECRET_KEY", !has_stripe && is_truthy(settings.get("BILLING_STARTS_AT"))),
        ("STRIPE_WEBHOOK_SECRET", has_stripe),
        ("STRIPE_PRICE_ID", has_stripe),
        ("BILLING_RETURN_URL", has_stripe),
        ("STRIPE_PUBLISHABLE_KEY", has_stripe && has_card_form),
    ];
    for (name, _) in required.iter().filter(|(name, needed)| *needed && !is_truthy(settings.get(name))) {
        context.add_issue(&format!("{name} is required for billing"), [(*name).into()]);
    }
}

fn env_schema() -> Schema {
    object([
        ("NODE_ENV", enumeration(["development", "production", "test", "provision"]).default("development")),
        ("POSTGRES_HOST", string()),
        ("POSTGRES_PORT", coerce_number().default(5432.0)),
        ("POSTGRES_USERNAME", string()),
        ("POSTGRES_PASSWORD", string()),
        ("POSTGRES_DATABASE", string()),
        ("POSTGRES_SSL", union([enumeration(["require", "allow", "prefer", "verify-full"]), boolean()]).default(false)),
        ("TOPOLOGY_FILE", string().default("./topology.dev.json")),
        ("LEGACY_SITE_CODE", string()),
        ("LEGACY_STORAGE_CLUSTER_CODE", string()),
        (
            "DISCORD_INVITE_RECYCLING_ENABLED",
            enumeration(["true", "false"]).default("false").transform(|value| (value.as_str() == Some("true")).into()),
        ),
        ("WEB_BASE_URL", url().default("http://localhost:5173")),
        ("EMAIL_UNSUBSCRIBE_SECRET", string().default("")),
        ("EMAIL_POSTAL_ADDRESS", string().default("")),
        ("STRIPE_SECRET_KEY", optional_setting("^(sk|rk)_(test|live)_", "Expected a Stripe secret or restricted key")),
        ("STRIPE_WEBHOOK_SECRET", optional_setting("^whsec_", "Expected a Stripe webhook signing secret")),
        ("STRIPE_PRICE_ID", optional_setting("^price_", "Expected a Stripe price id")),
        ("STRIPE_PUBLISHABLE_KEY", optional_setting("^pk_(test|live)_", "Expected a Stripe publishable key")),
        ("BILLING_RETURN_URL", url().or(literal("")).default("")),
        ("BILLING_SELF_MANAGED_COUNTRIES", country_list().prefault("US")),
        ("BILLING_REFUSED_COUNTRIES", country_list().prefault("AC,CN,CU,IR,KP,RU,SY,TA,XK")),
        (
            "BILLING_STARTS_AT",
            iso_date()
                .or(literal(""))
                .default("")
                .transform(|day| start_of_day(&day).map_or(JsValue::Null, JsValue::from)),
        ),
        ("BILLING_MINIMUM_MEGABYTE_MONTHS", count(125_952.0)),
        (
            "BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE",
            literal("").transform(|_| JsValue::Null).or(coerce_number().integer().min(0)).default(JsValue::Null),
        ),
        ("BILLING_MINIMUM_CHARGE", count(4200.0)),
        ("BILLING_MAX_CARRIED_PERIODS", count(2.0)),
    ])
    .super_refine(require_billing_settings)
}

#[js_function]
pub fn parse_env(input: &JsValue) -> Result<JsObject> {
    parse_all(&[env_schema()], input)
}

#[js_function]
pub fn parse_jwt_keys(input: &JsValue) -> Result<JsObject> {
    parse_all(&[jwt_keys_schema()], input)
}
