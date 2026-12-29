use backups_shared::features::feature_flag_by_key;
use component::{Ctx, Error, Maybe, Model, Rest, Result, component};
use indexmap::IndexSet;
use js_compat::JsDate;
use telemetry::LoggerRepository;

use crate::dto::admin::announcement::{AnnouncementCreateRequestDto, AnnouncementUpdateRequestDto};
use crate::dto::announcement::AnnouncementApp;
use crate::dto::auth::AuthDto;
use crate::repositories::announcement::{AnnouncementFields, AnnouncementRepository};
use crate::repositories::testing_group::TestingGroupRepository;
use crate::schema::tables::announcement::Announcement;

#[derive(Clone, Debug, Model)]
pub struct AnnouncementListResponse {
    pub items: Vec<Announcement>,
}

#[derive(Clone, Debug, Model)]
pub struct AnnouncementResponse {
    pub announcement: Announcement,
}

struct Fields {
    title: String,
    body: String,
    severity: String,
    dismissable: bool,
    show_signed_out: bool,
    link_label: Option<String>,
    link_url: Option<String>,
    expires_at: JsDate,
    apps: Vec<String>,
    connection_types: Vec<String>,
    feature_flags: Vec<String>,
    testing_group_ids: Vec<String>,
}

impl Fields {
    fn targets_users(&self) -> bool {
        [&self.connection_types, &self.feature_flags, &self.testing_group_ids].iter().any(|ids| !ids.is_empty())
    }

    fn change(&mut self, changes: AnnouncementUpdateRequestDto) {
        replace(&mut self.title, changes.title);
        replace(&mut self.body, changes.body);
        replace(&mut self.severity, changes.severity.map(|severity| severity.as_str().to_owned()));
        replace(&mut self.dismissable, changes.dismissable);
        replace(&mut self.show_signed_out, changes.show_signed_out);
        replace(&mut self.link_label, changes.link_label.defined());
        replace(&mut self.link_url, changes.link_url.defined());
        replace(&mut self.expires_at, changes.expires_at);
        replace(&mut self.apps, changes.apps.map(names));
        replace(&mut self.connection_types, changes.connection_types);
        replace(&mut self.feature_flags, changes.feature_flags);
        replace(&mut self.testing_group_ids, changes.testing_group_ids);
    }
}

impl From<AnnouncementCreateRequestDto> for Fields {
    fn from(dto: AnnouncementCreateRequestDto) -> Self {
        Self {
            title: dto.title,
            body: dto.body,
            severity: dto.severity.as_str().to_owned(),
            dismissable: dto.dismissable,
            show_signed_out: dto.show_signed_out,
            link_label: dto.link_label,
            link_url: dto.link_url,
            expires_at: dto.expires_at,
            apps: names(dto.apps),
            connection_types: dto.connection_types,
            feature_flags: dto.feature_flags,
            testing_group_ids: dto.testing_group_ids,
        }
    }
}

impl From<Announcement> for Fields {
    fn from(row: Announcement) -> Self {
        Self {
            title: row.title,
            body: row.body,
            severity: row.severity,
            dismissable: row.dismissable,
            show_signed_out: row.show_signed_out,
            link_label: row.link_label,
            link_url: row.link_url,
            expires_at: row.expires_at,
            apps: row.apps,
            connection_types: row.connection_types,
            feature_flags: row.feature_flags,
            testing_group_ids: row.testing_group_ids,
        }
    }
}

impl From<Fields> for AnnouncementFields {
    fn from(fields: Fields) -> Self {
        Self {
            title: fields.title.into(),
            body: fields.body.into(),
            severity: fields.severity.into(),
            dismissable: fields.dismissable.into(),
            show_signed_out: fields.show_signed_out.into(),
            link_label: Maybe::or_null(fields.link_label),
            link_url: Maybe::or_null(fields.link_url),
            expires_at: fields.expires_at.into(),
            apps: fields.apps.into(),
            connection_types: fields.connection_types.into(),
            feature_flags: fields.feature_flags.into(),
            testing_group_ids: fields.testing_group_ids.into(),
            ..Self::default()
        }
    }
}

fn replace<T>(field: &mut T, change: Option<T>) {
    if let Some(change) = change {
        *field = change;
    }
}

fn names(apps: Vec<AnnouncementApp>) -> Vec<String> {
    apps.into_iter().map(|app| app.as_str().to_owned()).collect()
}

fn unique(values: Vec<String>) -> Vec<String> {
    values.into_iter().collect::<IndexSet<_>>().into_iter().collect()
}

fn describe(row: Announcement) -> Announcement {
    Announcement { rest: Rest::default(), ..row }
}

fn unknown_announcement(id: &str) -> Error {
    Error::not_found(format!("No announcement with id {id}"))
}

#[component]
pub struct AnnouncementService {
    ctx: Ctx,
    announcements: AnnouncementRepository,
    testing_groups: TestingGroupRepository,
    logger: LoggerRepository,
}

#[component]
impl AnnouncementService {
    pub fn new(
        ctx: Ctx,
        announcements: AnnouncementRepository,
        testing_groups: TestingGroupRepository,
        logger: LoggerRepository,
    ) -> Self {
        Self { ctx, announcements, testing_groups, logger }
    }

    pub async fn list(&self) -> Result<AnnouncementListResponse> {
        let rows = self.announcements.list().await?;
        Ok(AnnouncementListResponse { items: rows.into_iter().map(describe).collect() })
    }

    pub async fn get(&self, id: &str) -> Result<AnnouncementResponse> {
        let announcement = self.announcements.get(id).await?.ok_or_else(|| unknown_announcement(id))?;
        Ok(AnnouncementResponse { announcement: describe(announcement) })
    }

    pub async fn create(&self, auth: &AuthDto, dto: AnnouncementCreateRequestDto) -> Result<AnnouncementResponse> {
        if dto.expires_at <= self.ctx.now() {
            return Err(Error::bad_request("expiresAt must be in the future"));
        }
        let fields = self.validated(dto.into()).await?;
        let created_by = auth.sub.clone().into();
        let announcement = self.announcements.create(AnnouncementFields { created_by, ..fields.into() }).await?;
        self.logger.info(format!("Announcement {} created by {}", announcement.id, auth.sub).into(), None);
        Ok(AnnouncementResponse { announcement: describe(announcement) })
    }

    pub async fn update(
        &self,
        auth: &AuthDto,
        id: &str,
        dto: AnnouncementUpdateRequestDto,
    ) -> Result<AnnouncementResponse> {
        let current = self.announcements.get(id).await?.ok_or_else(|| unknown_announcement(id))?;
        let mut fields = Fields::from(current);
        fields.change(dto);
        let fields = self.validated(fields).await?;
        let announcement =
            self.announcements.update(id, fields.into()).await?.ok_or_else(|| unknown_announcement(id))?;
        self.logger.info(format!("Announcement {id} updated by {}", auth.sub).into(), None);
        Ok(AnnouncementResponse { announcement: describe(announcement) })
    }

    pub async fn delete(&self, auth: &AuthDto, id: &str) -> Result<()> {
        if !self.announcements.delete(id).await? {
            return Err(unknown_announcement(id));
        }
        self.logger.info(format!("Announcement {id} deleted by {}", auth.sub).into(), None);
        Ok(())
    }

    async fn validated(&self, fields: Fields) -> Result<Fields> {
        if fields.link_label.is_none() != fields.link_url.is_none() {
            return Err(Error::bad_request("linkLabel and linkUrl must be set together"));
        }
        if fields.show_signed_out && fields.targets_users() {
            return Err(Error::bad_request(
                "Announcements that target connection types, feature flags or testing groups cannot be shown to \
                 signed-out visitors",
            ));
        }

        let is_unknown = |flag: &&str| feature_flag_by_key(flag).is_none();
        let unknown_flags: Vec<&str> = fields.feature_flags.iter().map(String::as_str).filter(is_unknown).collect();
        if !unknown_flags.is_empty() {
            return Err(Error::bad_request(format!("Unknown feature flags: {}", unknown_flags.join(", "))));
        }

        let testing_group_ids = unique(fields.testing_group_ids);
        let existing = self.testing_groups.existing_ids(&testing_group_ids).await?;
        let unknown_groups: Vec<&str> =
            testing_group_ids.iter().filter(|id| !existing.contains(id)).map(String::as_str).collect();
        if !unknown_groups.is_empty() {
            return Err(Error::bad_request(format!("Unknown testing groups: {}", unknown_groups.join(", "))));
        }

        Ok(Fields {
            apps: unique(fields.apps),
            connection_types: unique(fields.connection_types),
            feature_flags: unique(fields.feature_flags),
            testing_group_ids,
            ..fields
        })
    }
}
