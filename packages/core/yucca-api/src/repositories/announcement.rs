use component::{Ctx, Maybe, Model, Result, component};
use db::{Columns, Db, FromRow, Sql, SqlParam, params};
use js_compat::JsDate;

use crate::schema::tables::announcement::Announcement;

#[derive(Clone, Debug, Default, Model)]
pub struct AnnouncementFields {
    pub id: Maybe<String>,
    pub title: Maybe<String>,
    pub body: Maybe<String>,
    pub severity: Maybe<String>,
    pub dismissable: Maybe<bool>,
    pub show_signed_out: Maybe<bool>,
    pub link_label: Maybe<String>,
    pub link_url: Maybe<String>,
    pub expires_at: Maybe<JsDate>,
    pub apps: Maybe<Vec<String>>,
    pub connection_types: Maybe<Vec<String>>,
    pub feature_flags: Maybe<Vec<String>>,
    pub testing_group_ids: Maybe<Vec<String>>,
    pub created_by: Maybe<String>,
    pub created_at: Maybe<JsDate>,
    pub updated_at: Maybe<JsDate>,
}

impl AnnouncementFields {
    fn assign(self, columns: &mut Columns) {
        let array = |values: Maybe<Vec<String>>| values.map(SqlParam::array).defined();
        columns.set_defined("id", self.id.defined());
        columns.set_defined("title", self.title.defined());
        columns.set_defined("body", self.body.defined());
        columns.set_defined("severity", self.severity.defined());
        columns.set_defined("dismissable", self.dismissable.defined());
        columns.set_defined("showSignedOut", self.show_signed_out.defined());
        columns.set_defined("linkLabel", self.link_label.defined());
        columns.set_defined("linkUrl", self.link_url.defined());
        columns.set_defined("expiresAt", self.expires_at.defined());
        columns.set_defined("apps", array(self.apps));
        columns.set_defined("connectionTypes", array(self.connection_types));
        columns.set_defined("featureFlags", array(self.feature_flags));
        columns.set_defined("testingGroupIds", array(self.testing_group_ids));
        columns.set_defined("createdBy", self.created_by.defined());
        columns.set_defined("createdAt", self.created_at.defined());
        columns.set_defined("updatedAt", self.updated_at.defined());
    }
}

#[derive(Clone, Debug, Model)]
pub struct AnnouncementAudience {
    pub app: String,
    pub user_id: Option<String>,
    pub enabled_flags: Vec<String>,
}

#[component]
pub struct AnnouncementRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl AnnouncementRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn list(&self) -> Result<Vec<Announcement>> {
        self.db.query("select * from \"announcements\" order by \"createdAt\" desc", &[]).await?.collect()
    }

    pub async fn get(&self, id: &str) -> Result<Option<Announcement>> {
        let sql = "select * from \"announcements\" where \"id\" = $1::uuid";
        self.db.query(sql, &[id.into()]).await?.first().map(Announcement::from_row).transpose()
    }

    pub async fn create(&self, announcement: AnnouncementFields) -> Result<Announcement> {
        let mut sql = Sql::insert_into("announcements", |columns| announcement.assign(columns));
        sql.push(" returning *");
        Announcement::from_row(self.db.run(&sql).await?.first_or_throw()?)
    }

    pub async fn update(&self, id: &str, announcement: AnnouncementFields) -> Result<Option<Announcement>> {
        let now = self.ctx.now();
        let mut sql = Sql::update("announcements", |columns| {
            announcement.assign(columns);
            columns.set("updatedAt", now);
        });
        sql.filter_eq("id", id).push("::uuid returning *");
        self.db.run(&sql).await?.first().map(Announcement::from_row).transpose()
    }

    pub async fn delete(&self, id: &str) -> Result<bool> {
        let sql = "delete from \"announcements\" where \"id\" = $1::uuid";
        Ok(self.db.query(sql, &[id.into()]).await?.affected() > 0)
    }

    pub async fn list_active_for(&self, audience: AnnouncementAudience) -> Result<Vec<Announcement>> {
        let AnnouncementAudience { app, user_id, enabled_flags } = audience;
        let flags = SqlParam::array(enabled_flags);
        let rows = match user_id {
            Some(user_id) => self.db.query(ACTIVE_FOR_USER, &params![app, &user_id, &user_id, flags]).await?,
            None => self.db.query(ACTIVE_FOR_VISITOR, &params![true, app, None::<&str>, None::<&str>, flags]).await?,
        };
        rows.collect()
    }
}

macro_rules! active_announcements {
    ($visibility:literal, $app:literal, $user:literal, $member:literal, $flags:literal) => {
        concat!(
            r#"select * from "announcements" where "expiresAt" > now() and "#,
            $visibility,
            r#"(cardinality("apps") = 0 or "#,
            $app,
            r#" = any("apps")) and (cardinality("connectionTypes") = 0 or exists (
          select 1 from "connections"
          where "connections"."userId" = "#,
            $user,
            r#"::uuid and "connections"."type" = any("announcements"."connectionTypes")
        )) and (cardinality("testingGroupIds") = 0 or exists (
          select 1 from "testingGroupMembers"
          where "testingGroupMembers"."userId" = "#,
            $member,
            r#"::uuid
            and "testingGroupMembers"."testingGroupId" = any("announcements"."testingGroupIds")
        )) and (cardinality("featureFlags") = 0 or "featureFlags" && "#,
            $flags,
            r#"::varchar[]) order by "createdAt" desc"#
        )
    };
}

const ACTIVE_FOR_USER: &str = active_announcements!("", "$1", "$2", "$3", "$4");
const ACTIVE_FOR_VISITOR: &str = active_announcements!("\"showSignedOut\" = $1 and ", "$2", "$3", "$4", "$5");
