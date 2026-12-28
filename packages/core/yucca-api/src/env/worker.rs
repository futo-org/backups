use component::{Result, js_function};
use http_server::schema::{Schema, coerce_number, object, string, url};
use js_compat::{JsObject, JsValue};

use super::{href, millis_per, parse_all, setting};

setting::variables! {
    WorkerEnv {
        yucca_metrics_worker_port: f64 = "YUCCA_METRICS_WORKER_PORT",
        rados_access_key_id: Option<String> = "RADOS_ACCESS_KEY_ID",
        rados_secret_access_key: Option<String> = "RADOS_SECRET_ACCESS_KEY",
        account_deletion_delay_ms: f64 = "ACCOUNT_DELETION_DELAY_HOURS",
        rados_endpoint: Option<String> = "RADOS_ENDPOINT",
    }
}

pub(super) fn schema() -> Schema {
    object([
        ("YUCCA_METRICS_WORKER_PORT", coerce_number().min(1000)),
        ("RADOS_ACCESS_KEY_ID", string().optional()),
        ("RADOS_SECRET_ACCESS_KEY", string().optional()),
        ("ACCOUNT_DELETION_DELAY_HOURS", coerce_number().default(25.0).transform(millis_per(3_600_000.0))),
        ("RADOS_ENDPOINT", url().transform(href).optional()),
    ])
}

#[js_function]
pub fn parse_worker_env(input: &JsValue) -> Result<JsObject> {
    parse_all(&[schema()], input)
}
