use component::{Error, FromJs, Model, Result, component};
use http_server::schema::ZodError;
use js_compat::{JsObject, JsValue};

use crate::repositories::settings::SettingsRepository;
use crate::repositories::topology::TopologyRepository;
use crate::schema::tables::settings::Settings;
use crate::utils::js::text_at;
use crate::utils::settings::{SettingsScope, config_overrides_schema, parse_settings_scope};

#[derive(Clone, Debug, Model)]
pub struct SettingsListResponse {
    pub settings: Vec<Settings>,
}

#[derive(Clone, Debug, Model)]
pub struct SettingsEntryResponse {
    pub entry: Settings,
}

fn describe(issue: &JsValue) -> JsValue {
    let path = issue.get("path").and_then(JsValue::as_array).unwrap_or_default();
    let path: Vec<&str> = path.iter().filter_map(JsValue::as_str).collect();
    format!("{}: {}", path.join("."), text_at(issue, &["message"]).unwrap_or_default()).into()
}

fn invalid_settings(error: &ZodError) -> Error {
    let messages: Vec<JsValue> = error.issues().iter().map(describe).collect();
    let body = JsObject::new().with("message", messages).with("error", "Bad Request").with("statusCode", 400);
    Error::http_with_body("BadRequestException", 400, "Bad Request Exception", body)
}

#[component]
pub struct SettingsService {
    settings: SettingsRepository,
    topology: TopologyRepository,
}

#[component]
impl SettingsService {
    pub fn new(settings: SettingsRepository, topology: TopologyRepository) -> Self {
        Self { settings, topology }
    }

    pub async fn list(&self) -> Result<SettingsListResponse> {
        Ok(SettingsListResponse { settings: self.settings.list().await? })
    }

    pub async fn set(&self, scope: &str, value: JsValue) -> Result<SettingsEntryResponse> {
        self.validate_scope(scope)?;
        let parsed = config_overrides_schema().parse(value).map_err(|error| invalid_settings(&error))?;
        Ok(SettingsEntryResponse { entry: self.settings.set(scope, JsObject::from_js(parsed)?).await? })
    }

    pub async fn delete(&self, scope: &str) -> Result<()> {
        self.validate_scope(scope)?;
        self.settings.delete(scope).await
    }

    fn validate_scope(&self, scope: &str) -> Result<()> {
        let Some(scope) = parse_settings_scope(scope) else {
            return Err(Error::bad_request(format!(
                "Invalid scope '{scope}' (expected 'global', 'site:<code>' or 'cluster:<code>')"
            )));
        };
        let (is_known, kind, code) = match &scope {
            SettingsScope::Global => return Ok(()),
            SettingsScope::Site { code } => (self.topology.has_site(code)?, "site", code),
            SettingsScope::Cluster { code } => (self.topology.has_cluster(code)?, "cluster", code),
        };
        if !is_known {
            return Err(Error::bad_request(format!("Unknown {kind} '{code}'")));
        }
        Ok(())
    }
}
