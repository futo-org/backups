use component::{Result, component};
use js_compat::JsValue;

use crate::dto::announcement::AnnouncementSeverity;
use crate::dto::api::announcement::{AnnouncementDto, AnnouncementLink, AnnouncementListDto, AnnouncementListQueryDto};
use crate::dto::api::auth::AuthDto;
use crate::repositories::announcement::{AnnouncementAudience, AnnouncementRepository};
use crate::schema::tables::announcement::Announcement;
use crate::utils::js::is_truthy;

fn severity_rank(announcement: &AnnouncementDto) -> Option<u8> {
    AnnouncementSeverity::parse(&announcement.severity).map(|severity| match severity {
        AnnouncementSeverity::Danger => 0,
        AnnouncementSeverity::Warning => 1,
        AnnouncementSeverity::Success => 2,
        AnnouncementSeverity::Info => 3,
    })
}

fn describe(row: Announcement) -> AnnouncementDto {
    let link = match (row.link_label, row.link_url) {
        (Some(label), Some(url)) if !label.is_empty() && !url.is_empty() => Some(AnnouncementLink { label, url }),
        _ => None,
    };
    AnnouncementDto {
        id: row.id,
        title: row.title,
        body: row.body,
        severity: row.severity,
        dismissable: row.dismissable,
        link,
        expires_at: row.expires_at,
    }
}

fn enabled_flags(auth: &AuthDto) -> Vec<String> {
    let enabled = auth.features.iter().filter(|(_, enabled): &(&str, &JsValue)| is_truthy(Some(enabled)));
    enabled.map(|(flag, _)| flag.to_owned()).collect()
}

#[component]
pub struct AnnouncementService {
    announcements: AnnouncementRepository,
}

#[component]
impl AnnouncementService {
    pub fn new(announcements: AnnouncementRepository) -> Self {
        Self { announcements }
    }

    pub async fn list(&self, auth: Option<&AuthDto>, query: AnnouncementListQueryDto) -> Result<AnnouncementListDto> {
        let audience = AnnouncementAudience {
            app: query.app.as_str().into(),
            user_id: auth.map(|auth| auth.id.clone()),
            enabled_flags: auth.map(enabled_flags).unwrap_or_default(),
        };
        let rows = self.announcements.list_active_for(audience).await?;
        let mut items: Vec<_> = rows.into_iter().map(describe).collect();
        items.sort_by_key(severity_rank);
        Ok(AnnouncementListDto { items })
    }
}
