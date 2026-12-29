use backups_shared::connections::CONNECTION_TYPES;
use component::{Maybe, Model};
use http_server::schema::{Schema, Zod, array, enumeration, http_url, single_line_text, string, uuid};
use js_compat::{JsDate, JsValue};

use crate::dto::announcement::{AnnouncementApp, AnnouncementSeverity};

fn apps() -> Schema {
    array(AnnouncementApp::schema()).max(10).describe("Apps that show it; every app when empty")
}

fn connection_types() -> Schema {
    array(enumeration(CONNECTION_TYPES))
        .max(10)
        .describe("Users with a connection of one of these types; nobody is excluded when empty")
}

fn feature_flags() -> Schema {
    array(string()).max(50).describe("Users with one of these flags resolved on; nobody is excluded when empty")
}

fn testing_group_ids() -> Schema {
    array(uuid()).max(50).describe("Members of one of these testing groups; nobody is excluded when empty")
}

fn title() -> Schema {
    single_line_text().min(1).max(200)
}

fn body() -> Schema {
    string().trim().min(1).max(2000)
}

fn link_label() -> Schema {
    single_line_text().min(1).max(100).nullable()
}

fn link_url() -> Schema {
    http_url().max(2000).nullable()
}

fn empty() -> JsValue {
    JsValue::Array(Vec::new().into())
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct AdminAnnouncementDto {
    pub id: String,
    pub title: String,
    pub body: String,
    pub severity: AnnouncementSeverity,
    pub dismissable: bool,
    #[zod(.describe("Also shown to visitors who are not signed in"))]
    pub show_signed_out: bool,
    pub link_label: Option<String>,
    pub link_url: Option<String>,
    pub expires_at: JsDate,
    #[zod(apps())]
    pub apps: Vec<AnnouncementApp>,
    #[zod(connection_types())]
    pub connection_types: Vec<String>,
    #[zod(feature_flags())]
    pub feature_flags: Vec<String>,
    #[zod(testing_group_ids())]
    pub testing_group_ids: Vec<String>,
    pub created_by: String,
    pub created_at: JsDate,
    pub updated_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct AnnouncementListResponseDto {
    pub items: Vec<AdminAnnouncementDto>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct AnnouncementResponseDto {
    pub announcement: AdminAnnouncementDto,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct AnnouncementCreateRequestDto {
    #[zod(title())]
    pub title: String,
    #[zod(body())]
    pub body: String,
    pub severity: AnnouncementSeverity,
    pub dismissable: bool,
    #[zod(.default(false))]
    pub show_signed_out: bool,
    #[zod(link_label().default(JsValue::Null))]
    pub link_label: Option<String>,
    #[zod(link_url().default(JsValue::Null))]
    pub link_url: Option<String>,
    pub expires_at: JsDate,
    #[zod(apps().default(empty()))]
    pub apps: Vec<AnnouncementApp>,
    #[zod(connection_types().default(empty()))]
    pub connection_types: Vec<String>,
    #[zod(feature_flags().default(empty()))]
    pub feature_flags: Vec<String>,
    #[zod(testing_group_ids().default(empty()))]
    pub testing_group_ids: Vec<String>,
}

#[derive(Clone, Debug, Default, Model, PartialEq, Zod)]
pub struct AnnouncementUpdateRequestDto {
    #[model(optional)]
    #[zod(title().optional())]
    pub title: Option<String>,
    #[model(optional)]
    #[zod(body().optional())]
    pub body: Option<String>,
    #[model(optional)]
    pub severity: Option<AnnouncementSeverity>,
    #[model(optional)]
    pub dismissable: Option<bool>,
    #[model(optional)]
    pub show_signed_out: Option<bool>,
    #[zod(link_label().optional())]
    pub link_label: Maybe<String>,
    #[zod(link_url().optional())]
    pub link_url: Maybe<String>,
    #[model(optional)]
    pub expires_at: Option<JsDate>,
    #[model(optional)]
    #[zod(apps().optional())]
    pub apps: Option<Vec<AnnouncementApp>>,
    #[model(optional)]
    #[zod(connection_types().optional())]
    pub connection_types: Option<Vec<String>>,
    #[model(optional)]
    #[zod(feature_flags().optional())]
    pub feature_flags: Option<Vec<String>>,
    #[model(optional)]
    #[zod(testing_group_ids().optional())]
    pub testing_group_ids: Option<Vec<String>>,
}
