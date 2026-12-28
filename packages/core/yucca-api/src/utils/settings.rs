use component::{Model, js_function};
use http_server::schema::{Schema, number, strict_object, string};
use js_compat::JsValue;

use crate::utils::connections_math::is_valid_connections_math;

#[derive(Clone, Debug, Default, Model, PartialEq)]
#[model(rename_all = "snake_case")]
pub struct ConfigOverrides {
    #[model(optional)]
    pub restic_pack_size_mib: Option<f64>,
    #[model(optional)]
    pub connections_math: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Eq)]
#[model(tag = "kind")]
pub enum SettingsScope {
    Global,
    Site { code: String },
    Cluster { code: String },
}

pub fn config_overrides_schema() -> Schema {
    let is_valid = |value: &JsValue| value.as_str().is_some_and(is_valid_connections_math);
    strict_object([
        ("restic_pack_size_mib", number().integer().min(1).max(128).optional()),
        (
            "connections_math",
            string()
                .refine(is_valid)
                .error("Invalid connections_math expression (allowed: integers, cores, min, max, + - * /)")
                .optional(),
        ),
    ])
}

pub fn default_config() -> ConfigOverrides {
    ConfigOverrides { restic_pack_size_mib: Some(16.0), connections_math: Some("16".to_owned()) }
}

fn is_scope_code(code: &str) -> bool {
    let is_word = |byte: &u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    let is_known = |byte: &u8| is_word(byte) || *byte == b'-';
    code.len() <= 64 && code.as_bytes().first().is_some_and(is_word) && code.as_bytes().iter().all(is_known)
}

#[js_function]
#[js(null)]
pub fn parse_settings_scope(scope: &str) -> Option<SettingsScope> {
    if scope == "global" {
        return Some(SettingsScope::Global);
    }
    let (kind, code) = scope.split_once(':').filter(|(_, code)| is_scope_code(code))?;
    match kind {
        "site" => Some(SettingsScope::Site { code: code.to_owned() }),
        "cluster" => Some(SettingsScope::Cluster { code: code.to_owned() }),
        _ => None,
    }
}
