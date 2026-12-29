use component::Model;
use http_server::schema::Zod;

const MATH_DESCRIPTION: &str = "Client-evaluated expression: integers, cores, min, max, + - * /";

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[model(rename_all = "snake_case")]
pub struct MetaConfigDto {
    pub restic_pack_size_mib: f64,
    #[zod(.describe(MATH_DESCRIPTION))]
    pub connections_math: String,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
#[model(rename_all = "snake_case")]
pub struct MetaConfigOverridesDto {
    #[model(optional)]
    pub restic_pack_size_mib: Option<f64>,
    #[model(optional)]
    #[zod(.describe(MATH_DESCRIPTION))]
    pub connections_math: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[model(rename_all = "snake_case")]
pub struct MetaClusterDto {
    pub code: String,
    pub display_name: String,
    #[zod(.describe("Per-cluster overrides of the global and site config"))]
    pub cluster_config: MetaConfigOverridesDto,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[model(rename_all = "snake_case")]
pub struct MetaSiteDto {
    pub code: String,
    pub display_name: String,
    pub description: String,
    pub rest_url: String,
    pub default_cluster: String,
    #[zod(.describe("Per-site overrides of the global config"))]
    pub site_config: MetaConfigOverridesDto,
    pub clusters: Vec<MetaClusterDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[model(rename_all = "snake_case")]
pub struct MetaResponseDto {
    pub api_root: String,
    pub config: MetaConfigDto,
    pub default_site: String,
    pub sites: Vec<MetaSiteDto>,
}
