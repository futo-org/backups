use component::Model;
use http_server::schema::{Zod, boolean, int, record, single_line_text, string};
use js_compat::{JsDate, JsObject};

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct FeatureFlagDefDto {
    pub key: String,
    #[zod(.describe("Registry default when no override exists"))]
    pub default: bool,
    #[zod(.describe("experimental | beta | ga | retired"))]
    pub stage: String,
    pub description: String,
    pub since: String,
    #[zod(.describe("Number of users with an override for this flag"))]
    pub overrides: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct FeatureFlagListResponseDto {
    pub flags: Vec<FeatureFlagDefDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct FeatureOverrideDto {
    pub flag: String,
    pub value: bool,
    pub set_by: String,
    pub reason: Option<String>,
    pub updated_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserTestingGroupDto {
    pub id: String,
    pub name: String,
    #[zod(.describe("Registered flags this group turns on"))]
    pub granted_flags: Vec<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct UserFeaturesResponseDto {
    #[zod(record(string(), boolean())
        .describe("Resolved flags: override, else on when a testing group grants it, else registry default"))]
    pub features: JsObject,
    pub overrides: Vec<FeatureOverrideDto>,
    pub testing_groups: Vec<UserTestingGroupDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct FeatureOverrideSetRequestDto {
    pub value: bool,
    #[model(optional)]
    #[zod(single_line_text().max(500).optional())]
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct FeatureEnableBatchRequestDto {
    #[zod(int().min(1).max(500).describe("Enable for this many not-yet-overridden users, oldest first"))]
    pub count: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct FeatureUserDto {
    pub user_id: String,
    pub email: String,
    pub value: bool,
    pub set_by: String,
    pub reason: Option<String>,
    pub updated_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct FeatureUsersResponseDto {
    pub items: Vec<FeatureUserDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct FeatureEnableBatchResponseDto {
    pub enabled: Vec<FeatureUserDto>,
}
