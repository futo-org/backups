use component::{Ctx, JsMap, Model, Rest, Result, Row, component};
use db::{Db, Sql};

use crate::utils::chunked::chunked;
use crate::utils::rows::RowsExt;

#[derive(Clone, Debug, Model, Row)]
pub struct AudienceMember {
    pub email: String,
    pub name: String,
    pub user_id: Option<String>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model)]
pub struct Recipient {
    pub email: String,
    pub name: String,
    pub user_id: Option<String>,
    pub invite_code: Option<String>,
}

#[derive(Row)]
struct PendingInvite {
    email: String,
    invite_code: String,
}

fn select_users(include_disabled: bool) -> Sql {
    let mut sql =
        Sql::new("select \"users\".\"email\", \"users\".\"name\", \"users\".\"id\" as \"userId\" from \"users\"");
    if !include_disabled {
        sql.filter_eq("users.disabled", false);
    }
    sql
}

fn push_has_override(sql: &mut Sql, flag: &str, value: bool) {
    sql.push(
        "exists (select \"userFeatureFlagOverride\".\"id\" from \"userFeatureFlagOverride\" \
         where \"userFeatureFlagOverride\".\"userId\" = \"users\".\"id\" and \"userFeatureFlagOverride\".\"flag\" = ",
    );
    sql.bind(flag).push(" and \"userFeatureFlagOverride\".\"value\" = ").bind(value).push(")");
}

fn push_has_testing_group(sql: &mut Sql, flag: &str, granting_stages: &[String]) {
    sql.push(
        "exists (select \"testingGroupMembers\".\"id\" from \"testingGroupMembers\" \
         inner join \"testingGroups\" on \"testingGroups\".\"id\" = \"testingGroupMembers\".\"testingGroupId\" \
         where \"testingGroupMembers\".\"userId\" = \"users\".\"id\" and ",
    );
    if granting_stages.is_empty() {
        sql.bind(flag).push(" = any(\"testingGroups\".\"flags\"))");
        return;
    }
    sql.push("(").bind(flag).push(" = any(\"testingGroups\".\"flags\") or \"testingGroups\".\"stage\" in ");
    sql.bind_list(granting_stages).push("))");
}

#[component]
pub struct EmailAudienceRepository {
    db: Db,
}

#[component]
impl EmailAudienceRepository {
    pub fn new(_ctx: Ctx, db: Db) -> Self {
        Self { db }
    }

    pub async fn all_users(&self, include_disabled: bool) -> Result<Vec<AudienceMember>> {
        self.db.run(&select_users(include_disabled)).await?.collect()
    }

    pub async fn users_by_ids(&self, ids: &[String]) -> Result<Vec<AudienceMember>> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut sql = select_users(true);
        sql.filter_in("users.id", ids);
        self.db.run(&sql).await?.collect()
    }

    pub async fn users_by_emails(&self, emails: &[String]) -> Result<Vec<AudienceMember>> {
        if emails.is_empty() {
            return Ok(Vec::new());
        }
        let mut sql = select_users(true);
        sql.filter().push("lower(\"users\".\"email\") in ").bind_list(emails);
        self.db.run(&sql).await?.collect()
    }

    pub async fn users_with_flag(
        &self,
        flag: &str,
        enabled_by_default: bool,
        granting_stages: &[String],
        include_disabled: bool,
    ) -> Result<Vec<AudienceMember>> {
        let mut sql = select_users(include_disabled);
        sql.filter();
        if enabled_by_default {
            sql.push("not ");
            push_has_override(&mut sql, flag, false);
        } else {
            sql.push("(");
            push_has_override(&mut sql, flag, true);
            sql.push(" or (");
            push_has_testing_group(&mut sql, flag, granting_stages);
            sql.push(" and not ");
            push_has_override(&mut sql, flag, false);
            sql.push("))");
        }
        self.db.run(&sql).await?.collect()
    }

    pub async fn users_with_connection_types(
        &self,
        types: &[String],
        include_disabled: bool,
    ) -> Result<Vec<AudienceMember>> {
        let mut sql = select_users(include_disabled);
        sql.filter()
            .push(
                "exists (select \"connections\".\"id\" from \"connections\" \
                 where \"connections\".\"userId\" = \"users\".\"id\" and \"connections\".\"type\" in ",
            )
            .bind_list(types)
            .push(")");
        self.db.run(&sql).await?.collect()
    }

    pub async fn allowlist_pending(&self) -> Result<Vec<AudienceMember>> {
        const PENDING: &str = "select \"userAllowlist\".\"email\" from \"userAllowlist\" \
             where \"userAllowlist\".\"email\" is not null and \"userAllowlist\".\"inviteUsed\" = $1 \
             and not exists (select \"users\".\"id\" from \"users\" \
             where lower(\"users\".\"email\") = lower(\"userAllowlist\".\"email\"))";
        let emails: Vec<String> = self.db.query(PENDING, &[false.into()]).await?.values("email")?;
        let member = |email| AudienceMember { email, name: String::new(), user_id: None, rest: Rest::default() };
        Ok(emails.into_iter().map(member).collect())
    }

    pub async fn pending_invite_codes(&self, emails: &[String]) -> Result<JsMap<String, String>> {
        let mut codes = JsMap::default();
        for chunk in chunked(emails, None) {
            let mut sql = Sql::new(
                "select lower(\"userAllowlist\".\"email\") as \"email\", \"userAllowlist\".\"inviteCode\" \
                 from \"userAllowlist\"",
            );
            sql.filter().push("lower(\"userAllowlist\".\"email\") in ").bind_list(chunk);
            sql.filter_eq("userAllowlist.inviteUsed", false);
            let invites: Vec<PendingInvite> = self.db.run(&sql).await?.collect()?;
            codes.extend(invites.into_iter().map(|invite| (invite.email, invite.invite_code)));
        }
        Ok(codes)
    }
}
