use std::collections::HashMap;
use std::sync::Arc;

use component::{EnvSource, Result};
use js_compat::{JsDate, JsValue};
use yucca_api::env::{AdminEnv, ApiEnv, Env, NodeEnv, ParsedEnv, Role, WorkerEnv};

struct Process(HashMap<&'static str, &'static str>);

impl EnvSource for Process {
    fn get(&self, name: &str) -> JsValue {
        self.0.get(name).copied().map_or(JsValue::Undefined, JsValue::from)
    }
}

const SHARED: [(&str, &str); 6] = [
    ("POSTGRES_HOST", "localhost"),
    ("POSTGRES_USERNAME", "postgres"),
    ("POSTGRES_PASSWORD", "postgres"),
    ("POSTGRES_DATABASE", "yucca"),
    ("LEGACY_SITE_CODE", "local"),
    ("LEGACY_STORAGE_CLUSTER_CODE", "local-dev"),
];

const ADMIN: [(&str, &str); 7] = [
    ("YUCCA_ADMIN_API_PORT", "3030"),
    ("JWT_PRIVATE_KEY", "key"),
    ("OIDC_ADMIN_ISSUER", "https://id.example"),
    ("OIDC_ADMIN_CLIENT_ID", "admin"),
    ("OIDC_ADMIN_CLIENT_SECRET", "secret"),
    ("OIDC_ADMIN_REDIRECT_URI", "https://admin.example/callback"),
    ("OIDC_ADMIN_LOGOUT_REDIRECT_URI", "https://admin.example/logout"),
];

fn load(role: Role, settings: &[(&'static str, &'static str)]) -> Result<ParsedEnv> {
    let settings = SHARED.iter().chain(settings).copied().collect();
    ParsedEnv::load(role, Arc::new(Process(settings)))
}

fn missing_settings(role: Role, settings: &[(&'static str, &'static str)]) -> String {
    let error = load(role, settings).err().expect("the settings are incomplete");
    assert_eq!(error.name(), "ZodError");
    error.message().to_owned()
}

#[test]
fn the_admin_role_starts_without_the_customer_api_settings() {
    let parsed = load(Role::Admin, &ADMIN).unwrap();
    let source: &dyn EnvSource = &parsed;
    let (env, admin) = (Env::from(source), AdminEnv::from(source));

    assert_eq!(env.node_env(), NodeEnv::Development);
    assert_eq!((env.postgres_host().as_str(), env.postgres_port()), ("localhost", 5432.0));
    assert_eq!(env.billing_self_managed_countries(), ["US"]);
    assert_eq!((env.billing_starts_at(), env.billing_minimum_megabyte_months_charge()), (None, None));
    assert_eq!((admin.yucca_admin_api_port(), admin.jwt_expires_in().as_str()), (3030.0, "24h"));
    assert_eq!(admin.oidc_admin_issuer(), "https://id.example/");
    assert_eq!((admin.oidc_admin_allow_insecure(), admin.oidc_admin_require_pkce()), (false, true));
    assert_eq!((admin.jwt_private_key().as_deref(), admin.clerk_secret_key()), (Some("key"), None));
}

#[test]
fn the_worker_role_starts_without_the_customer_api_settings() {
    let settings = [("YUCCA_METRICS_WORKER_PORT", "3050"), ("ACCOUNT_DELETION_DELAY_HOURS", "1.5")];
    let parsed = load(Role::Worker, &settings).unwrap();
    let worker = WorkerEnv::from(&parsed as &dyn EnvSource);

    assert_eq!((worker.yucca_metrics_worker_port(), worker.account_deletion_delay_ms()), (3050.0, 5_400_000.0));
    assert_eq!(worker.rados_endpoint(), None);
}

#[test]
fn the_api_role_needs_the_customer_api_settings() {
    let issues = missing_settings(Role::Api, &[]);

    for name in ["YUCCA_API_PORT", "OIDC_ISSUER", "OIDC_DEVICE_CLIENT_ID", "JWT_HYBRID_PRIVATE_KEY"] {
        assert!(issues.contains(name), "{name} is not reported");
    }
}

#[test]
fn the_shared_settings_are_checked_before_those_of_the_role() {
    let process = Arc::new(Process(HashMap::new()));
    let error = ParsedEnv::load(Role::Api, process).err().expect("nothing is set");

    assert!(error.message().contains("POSTGRES_HOST"));
    assert!(!error.message().contains("YUCCA_API_PORT"));
}

#[test]
fn undeclared_variables_and_transformed_settings_are_read_from_the_same_source() {
    let settings = [
        ("YUCCA_METRICS_WORKER_PORT", "3050"),
        ("CLICOLOR", "1"),
        ("BILLING_STARTS_AT", "2027-01-01"),
        ("STRIPE_SECRET_KEY", "sk_test_1"),
        ("STRIPE_WEBHOOK_SECRET", "whsec_1"),
        ("STRIPE_PRICE_ID", "price_1"),
        ("STRIPE_PUBLISHABLE_KEY", "pk_test_1"),
        ("BILLING_RETURN_URL", "https://backups.example/billing"),
    ];
    let parsed = load(Role::Worker, &settings).unwrap();

    assert_eq!(parsed.get("CLICOLOR"), "1".into());
    assert!(parsed.get("YUCCA_API_PORT").is_undefined());
    assert_eq!(Env::from(&parsed as &dyn EnvSource).billing_starts_at(), Some(JsDate(1_798_761_600_000)));
    assert_eq!(ApiEnv::from(&parsed as &dyn EnvSource).oidc_issuer(), "");
}
