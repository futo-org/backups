use std::collections::HashSet;
use std::sync::{Arc, LazyLock, PoisonError, RwLock};

use component::{Error, FromJs, Model, Result, component, js_function};
use http_server::schema::{
    Refinement, Schema, array, boolean, enumeration, literal, number, object, strict_object, string, url,
};
use js_compat::JsValue;

use crate::utils::js::{from_zod_error, is_truthy, text_at};

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub enum BackendSource {
    File,
    Dns,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub enum BackendScheme {
    Http,
    Https,
}

#[derive(Clone, Debug, Model, PartialEq)]
#[model(rename_all = "snake_case")]
pub struct TopologyS3 {
    pub endpoint: String,
    pub region: String,
    pub force_path_style: bool,
    pub access_key_env: String,
    pub secret_key_env: String,
    #[model(optional)]
    pub backend_source: Option<BackendSource>,
    #[model(optional)]
    pub backend_file: Option<String>,
    #[model(optional)]
    pub backend_dns_host: Option<String>,
    #[model(optional)]
    pub backend_scheme: Option<BackendScheme>,
    #[model(optional)]
    pub backend_port: Option<String>,
    #[model(optional)]
    pub pin_host: Option<bool>,
    #[model(optional)]
    pub tls_skip_verify: Option<bool>,
    #[model(optional)]
    pub probe_bucket: Option<String>,
    #[model(optional)]
    pub eject_threshold: Option<f64>,
    #[model(optional)]
    pub reconcile_interval_ms: Option<f64>,
}

#[derive(Clone, Debug, Model, PartialEq)]
#[model(rename_all = "snake_case")]
pub struct TopologyStorageCluster {
    pub code: String,
    pub display_name: String,
    pub active: bool,
    #[model(optional)]
    pub rgw_admin_endpoint: Option<String>,
    #[model(optional)]
    pub s3: Option<TopologyS3>,
}

#[derive(Clone, Debug, Model, PartialEq)]
#[model(rename_all = "snake_case")]
pub struct TopologySite {
    pub code: String,
    pub display_name: String,
    pub description: String,
    pub rest_url: String,
    pub default_cluster: String,
    pub clusters: Vec<Arc<TopologyStorageCluster>>,
}

#[derive(Clone, Debug, Model, PartialEq)]
#[model(rename_all = "snake_case")]
pub struct Topology {
    pub schema_version: f64,
    pub default_site: String,
    pub sites: Vec<Arc<TopologySite>>,
}

fn code_schema() -> Schema {
    string().regex("^[a-z0-9][a-z0-9-]{0,63}$", "").error("Codes must be lowercase alphanumeric/dashes")
}

fn env_name_schema() -> Schema {
    string().regex("^[A-Z_][A-Z0-9_]*$", "").error("Environment variable names must be uppercase")
}

fn s3_schema() -> Schema {
    strict_object([
        ("endpoint", url()),
        ("region", string().min(1).default("us-east-1")),
        ("force_path_style", boolean().default(true)),
        ("access_key_env", env_name_schema()),
        ("secret_key_env", env_name_schema()),
        ("backend_source", enumeration(["file", "dns"]).optional()),
        ("backend_file", string().min(1).optional()),
        ("backend_dns_host", string().min(1).optional()),
        ("backend_scheme", enumeration(["http", "https"]).optional()),
        ("backend_port", string().regex(r"^\d+$", "").optional()),
        ("pin_host", boolean().optional()),
        ("tls_skip_verify", boolean().optional()),
        ("probe_bucket", string().min(1).optional()),
        ("eject_threshold", number().integer().min(1).optional()),
        ("reconcile_interval_ms", number().integer().min(1).optional()),
    ])
}

fn storage_cluster_schema() -> Schema {
    object([
        ("code", code_schema()),
        ("display_name", string().min(1)),
        ("active", boolean().default(false)),
        ("rgw_admin_endpoint", url().optional()),
        ("s3", s3_schema().optional()),
    ])
    .strict()
}

fn site_schema() -> Schema {
    object([
        ("code", code_schema()),
        ("display_name", string().min(1)),
        ("description", string().default("")),
        ("rest_url", url()),
        ("default_cluster", code_schema()),
        ("clusters", array(storage_cluster_schema()).min(1)),
    ])
    .strict()
}

fn topology_schema() -> &'static Schema {
    static SCHEMA: LazyLock<Schema> = LazyLock::new(|| {
        let shape =
            [("schema_version", literal(1.0)), ("default_site", code_schema()), ("sites", array(site_schema()).min(1))];
        strict_object(shape).super_refine(check_consistency)
    });
    &SCHEMA
}

fn text<'a>(value: &'a JsValue, key: &str) -> &'a str {
    text_at(value, &[key]).unwrap_or_default()
}

fn items<'a>(value: &'a JsValue, key: &str) -> &'a [JsValue] {
    value.get(key).and_then(JsValue::as_array).unwrap_or_default()
}

fn check_consistency(topology: &JsValue, context: &mut Refinement) {
    let mut site_codes = HashSet::new();
    let mut fleet_cluster_codes = HashSet::new();
    for site in items(topology, "sites") {
        let code = text(site, "code");
        if !site_codes.insert(code) {
            context.add_issue(&format!("Duplicate site code '{code}'"), []);
        }
        check_clusters(site, code, &mut fleet_cluster_codes, context);
    }
    let default_site = text(topology, "default_site");
    if !site_codes.contains(default_site) {
        context.add_issue(&format!("default_site '{default_site}' is not a declared site"), []);
    }
}

fn check_clusters<'a>(
    site: &'a JsValue,
    site_code: &str,
    fleet_cluster_codes: &mut HashSet<&'a str>,
    context: &mut Refinement,
) {
    let mut add = |message: String| context.add_issue(&message, []);
    let clusters = items(site, "clusters");
    let mut cluster_codes = HashSet::new();
    for cluster in clusters {
        let code = text(cluster, "code");
        if !cluster_codes.insert(code) {
            add(format!("Duplicate cluster code '{code}' in site '{site_code}'"));
        }
        if !fleet_cluster_codes.insert(code) {
            add(format!("Duplicate fleet cluster code '{code}'"));
        }
        if !code.strip_prefix(site_code).is_some_and(|rest| rest.starts_with('-')) {
            add(format!("Cluster code '{code}' must start with its site code '{site_code}-'"));
        }
        for (source, setting) in [("file", "backend_file"), ("dns", "backend_dns_host")] {
            let s3 = cluster.get("s3");
            let is_source = s3.is_some_and(|s3| text(s3, "backend_source") == source);
            if is_source && !is_truthy(s3.and_then(|s3| s3.get(setting))) {
                add(format!("Cluster '{code}' requires s3.{setting} when backend_source is '{source}'"));
            }
        }
    }

    let default_cluster = text(site, "default_cluster");
    if !cluster_codes.contains(default_cluster) {
        add(format!("Site '{site_code}' default_cluster '{default_cluster}' is not one of its clusters"));
    }
    let active = clusters.iter().filter(|cluster| is_truthy(cluster.get("active"))).count();
    if active != 1 {
        add(format!("Site '{site_code}' must have exactly one active cluster, found {active}"));
    }
}

#[js_function]
pub fn parse_topology(input: JsValue) -> Result<Topology> {
    let topology = topology_schema().parse(input).map_err(|error| from_zod_error(&error))?;
    Topology::from_js(topology)
}

#[component]
pub struct TopologyRepository {
    topology: RwLock<Option<Arc<Topology>>>,
}

impl Default for TopologyRepository {
    fn default() -> Self {
        Self::new()
    }
}

#[component]
impl TopologyRepository {
    pub fn new() -> Self {
        Self { topology: RwLock::default() }
    }

    pub fn load(&self, input: JsValue) -> Result<Arc<Topology>> {
        let topology = Arc::new(parse_topology(input)?);
        *self.topology.write().unwrap_or_else(PoisonError::into_inner) = Some(topology.clone());
        Ok(topology)
    }

    pub fn get(&self) -> Result<Arc<Topology>> {
        let topology = self.topology.read().unwrap_or_else(PoisonError::into_inner);
        topology.clone().ok_or_else(|| Error::plain("Topology has not been loaded"))
    }

    pub fn get_site(&self, code: Option<&str>) -> Result<Arc<TopologySite>> {
        let topology = self.get()?;
        let resolved = code.unwrap_or(&topology.default_site);
        let site = topology.sites.iter().find(|site| site.code == resolved);
        site.cloned().ok_or_else(|| Error::bad_request(format!("Unknown site '{resolved}'")))
    }

    pub fn has_site(&self, code: &str) -> Result<bool> {
        Ok(self.get()?.sites.iter().any(|site| site.code == code))
    }

    pub fn has_cluster(&self, code: &str) -> Result<bool> {
        Ok(self.get()?.sites.iter().flat_map(|site| &site.clusters).any(|cluster| cluster.code == code))
    }

    pub fn get_active_cluster(&self, site: &TopologySite) -> Result<Arc<TopologyStorageCluster>> {
        let active = site.clusters.iter().find(|cluster| cluster.active);
        active.cloned().ok_or_else(|| Error::plain(format!("Site '{}' has no active cluster", site.code)))
    }
}
