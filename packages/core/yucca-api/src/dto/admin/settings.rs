use component::Model;
use http_server::schema::Zod;
use js_compat::JsDate;

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
#[model(rename_all = "snake_case")]
pub struct SettingsValueDto {
    #[model(optional)]
    pub restic_pack_size_mib: Option<f64>,
    #[model(optional)]
    #[zod(.describe("Client-evaluated expression: integers, cores, min, max, + - * /"))]
    pub connections_math: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct SettingsEntryDto {
    #[zod(.describe("'global', 'site:<code>' or 'cluster:<code>'"))]
    pub scope: String,
    pub value: SettingsValueDto,
    pub updated_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct SettingsEntryResponseDto {
    pub entry: SettingsEntryDto,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct SettingsListResponseDto {
    pub settings: Vec<SettingsEntryDto>,
}
