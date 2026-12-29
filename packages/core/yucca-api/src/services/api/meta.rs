use component::{Ctx, Result, ToJs, component};
use indexmap::IndexMap;
use js_compat::{JsObject, JsValue};

use crate::dto::api::meta::{MetaClusterDto, MetaResponseDto, MetaSiteDto};
use crate::env::ApiEnv;
use crate::repositories::settings::SettingsRepository;
use crate::repositories::topology::{TopologyRepository, TopologySite};
use crate::utils::settings::default_config;

fn overrides_for(overrides: &IndexMap<String, JsValue>, scope: &str) -> JsValue {
    match overrides.get(scope) {
        Some(value) if !value.is_nullish() => value.clone(),
        _ => JsObject::new().into(),
    }
}

fn spread(value: JsValue) -> JsObject {
    let indexed =
        |values: Vec<JsValue>| values.into_iter().enumerate().map(|(i, value)| (i.to_string(), value)).collect();
    match value {
        JsValue::Object(object) => object,
        JsValue::Array(values) => indexed(values.into_vec()),
        JsValue::String(text) => {
            indexed(text.encode_utf16().map(|unit| String::from_utf16_lossy(&[unit]).into()).collect())
        }
        _ => JsObject::new(),
    }
}

fn describe(site: &TopologySite, overrides: &IndexMap<String, JsValue>) -> MetaSiteDto {
    let clusters = site.clusters.iter().map(|cluster| MetaClusterDto {
        code: cluster.code.clone(),
        display_name: cluster.display_name.clone(),
        cluster_config: overrides_for(overrides, &format!("cluster:{}", cluster.code)),
    });
    MetaSiteDto {
        code: site.code.clone(),
        display_name: site.display_name.clone(),
        description: site.description.clone(),
        rest_url: site.rest_url.clone(),
        default_cluster: site.default_cluster.clone(),
        site_config: overrides_for(overrides, &format!("site:{}", site.code)),
        clusters: clusters.collect(),
    }
}

#[component]
pub struct MetaService {
    ctx: Ctx,
    topology: TopologyRepository,
    settings: SettingsRepository,
}

#[component]
impl MetaService {
    pub fn new(ctx: Ctx, topology: TopologyRepository, settings: SettingsRepository) -> Self {
        Self { ctx, topology, settings }
    }

    pub async fn get_meta(&self) -> Result<MetaResponseDto> {
        let overrides = self.settings.get_all().await?;
        let topology = self.topology.get()?;
        let mut config = spread(default_config().to_js());
        config.extend(spread(overrides_for(&overrides, "global")));
        Ok(MetaResponseDto {
            api_root: ApiEnv::new(&self.ctx).api_root(),
            config,
            default_site: topology.default_site.clone(),
            sites: topology.sites.iter().map(|site| describe(site, &overrides)).collect(),
        })
    }
}
