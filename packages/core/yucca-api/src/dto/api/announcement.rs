use component::Model;
use http_server::schema::Zod;
use js_compat::JsDate;

use crate::dto::announcement::{AnnouncementApp, AnnouncementSeverity};

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(unnamed)]
pub struct AnnouncementLink {
    pub label: String,
    pub url: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct AnnouncementDto {
    pub id: String,
    pub title: String,
    #[zod(.describe("Plain text; may contain line breaks"))]
    pub body: String,
    #[zod(AnnouncementSeverity::schema())]
    pub severity: String,
    #[zod(.describe("Clients remember dismissals locally, keyed by id"))]
    pub dismissable: bool,
    pub link: Option<AnnouncementLink>,
    pub expires_at: JsDate,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct AnnouncementListQueryDto {
    #[zod(.describe("The app asking, matched against the targeted apps"))]
    pub app: AnnouncementApp,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct AnnouncementListDto {
    #[zod(.describe("Most severe first, then newest first"))]
    pub items: Vec<AnnouncementDto>,
}
