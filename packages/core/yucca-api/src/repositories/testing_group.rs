use component::{Ctx, Maybe, Model, Rest, Result, Row, component};
use db::{Columns, Db, Sql, SqlParam};
use js_compat::{JsDate, to_number};

use crate::schema::tables::testing_group::TestingGroup;
use crate::schema::tables::testing_group_invite_link::TestingGroupInviteLink;

macro_rules! usable_link {
    () => {
        "(\"testingGroupInviteLinks\".\"revokedAt\" is null \
         and (\"testingGroupInviteLinks\".\"expiresAt\" is null \
         or \"testingGroupInviteLinks\".\"expiresAt\" > clock_timestamp()) \
         and (\"testingGroupInviteLinks\".\"maxUses\" is null \
         or \"testingGroupInviteLinks\".\"uses\" < \"testingGroupInviteLinks\".\"maxUses\"))"
    };
}

#[derive(Clone, Debug, Default, Model)]
pub struct NewTestingGroup {
    pub id: Maybe<String>,
    pub name: String,
    pub description: Maybe<String>,
    pub discord_tester_role: Maybe<bool>,
    pub stage: Maybe<String>,
    pub flags: Maybe<Vec<String>>,
    pub created_at: Maybe<JsDate>,
    pub updated_at: Maybe<JsDate>,
}

#[derive(Clone, Debug, Default, Model)]
pub struct TestingGroupUpdate {
    pub name: Maybe<String>,
    pub description: Maybe<String>,
    pub discord_tester_role: Maybe<bool>,
    pub stage: Maybe<String>,
    pub flags: Maybe<Vec<String>>,
}

#[derive(Clone, Debug, Default, Model)]
pub struct NewTestingGroupInviteLink {
    pub id: Maybe<String>,
    pub testing_group_id: String,
    pub label: Maybe<String>,
    pub token: String,
    pub max_uses: Maybe<f64>,
    pub uses: Maybe<f64>,
    pub expires_at: Maybe<JsDate>,
    pub revoked_at: Maybe<JsDate>,
    pub created_by: String,
    pub created_at: Maybe<JsDate>,
}

#[derive(Clone, Debug, Model, Row)]
pub struct TestingGroupWithMemberCount {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub stage: Option<String>,
    pub flags: Vec<String>,
    pub created_at: JsDate,
    pub updated_at: JsDate,
    pub discord_tester_role: bool,
    pub member_count: String,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Row)]
pub struct TestingGroupMemberSummary {
    pub user_id: String,
    pub email: String,
    pub name: String,
    pub added_by: String,
    pub invite_link_id: Option<String>,
    pub invite_link_label: Option<String>,
    pub created_at: JsDate,
}

#[derive(Clone, Debug, Model, Row)]
pub struct TestingGroupCandidate {
    pub id: String,
    pub email: String,
    pub disabled: bool,
}

#[derive(Clone, Debug, Model, Row)]
pub struct TestingGroupInvitation {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
}

#[derive(Clone, Debug, Model, Row)]
pub struct JoinedTestingGroup {
    pub id: String,
    pub name: String,
    pub stage: Option<String>,
    pub flags: Vec<String>,
    pub joined_at: JsDate,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub enum TestingGroupJoinResult {
    Joined,
    #[model(rename = "already-member")]
    AlreadyMember,
    Invalid,
}

#[derive(Row)]
struct MemberCount {
    count: String,
}

#[derive(Row)]
struct MemberId {
    user_id: String,
}

#[derive(Row)]
struct GroupId {
    id: String,
}

#[derive(Row)]
struct UsableLink {
    id: String,
    testing_group_id: String,
}

#[component]
pub struct TestingGroupRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl TestingGroupRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn list(&self) -> Result<Vec<TestingGroupWithMemberCount>> {
        let sql = "select \"testingGroups\".*, (select count(*) as \"count\" from \"testingGroupMembers\" \
             where \"testingGroupMembers\".\"testingGroupId\" = \"testingGroups\".\"id\") as \"memberCount\" \
             from \"testingGroups\" order by \"testingGroups\".\"name\" asc";
        self.db.query(sql, &[]).await?.collect()
    }

    pub async fn get(&self, id: &str) -> Result<Option<TestingGroup>> {
        self.db.query("select * from \"testingGroups\" where \"id\" = $1::uuid", &[id.into()]).await?.take_first()
    }

    pub async fn create(&self, group: NewTestingGroup) -> Result<TestingGroup> {
        let mut sql = Sql::insert_into("testingGroups", |columns| {
            columns.set_defined("id", group.id.defined());
            columns.set("name", group.name);
            columns.set_defined("description", group.description.defined());
            columns.set_defined("discordTesterRole", group.discord_tester_role.defined());
            columns.set_defined("stage", group.stage.defined());
            columns.set_defined("flags", group.flags.map(SqlParam::array).defined());
            columns.set_defined("createdAt", group.created_at.defined());
            columns.set_defined("updatedAt", group.updated_at.defined());
        });
        sql.push(" returning *");
        self.db.run(&sql).await?.take_first_or_throw()
    }

    pub async fn update(&self, id: &str, group: TestingGroupUpdate) -> Result<Option<TestingGroup>> {
        let mut sql = Sql::update("testingGroups", |columns| {
            columns.set_defined("name", group.name.defined());
            columns.set_defined("description", group.description.defined());
            columns.set_defined("discordTesterRole", group.discord_tester_role.defined());
            columns.set_defined("stage", group.stage.defined());
            columns.set_defined("flags", group.flags.map(SqlParam::array).defined());
            columns.set("updatedAt", self.ctx.now());
        });
        sql.filter_eq("id", id).push("::uuid returning *");
        self.db.run(&sql).await?.take_first()
    }

    pub async fn delete(&self, id: &str) -> Result<bool> {
        let deleted = self.db.query("delete from \"testingGroups\" where \"id\" = $1::uuid", &[id.into()]).await?;
        Ok(deleted.affected() > 0)
    }

    pub async fn list_members(&self, testing_group_id: &str) -> Result<Vec<TestingGroupMemberSummary>> {
        let sql = "select \"testingGroupMembers\".\"userId\", \"users\".\"email\", \"users\".\"name\", \
             \"testingGroupMembers\".\"addedBy\", \"testingGroupMembers\".\"inviteLinkId\", \
             \"testingGroupInviteLinks\".\"label\" as \"inviteLinkLabel\", \"testingGroupMembers\".\"createdAt\" \
             from \"testingGroupMembers\" inner join \"users\" on \"users\".\"id\" = \"testingGroupMembers\".\"userId\" \
             left join \"testingGroupInviteLinks\" \
             on \"testingGroupInviteLinks\".\"id\" = \"testingGroupMembers\".\"inviteLinkId\" \
             where \"testingGroupMembers\".\"testingGroupId\" = $1::uuid \
             order by \"testingGroupMembers\".\"createdAt\" desc";
        self.db.query(sql, &[testing_group_id.into()]).await?.collect()
    }

    pub async fn count_members(&self, testing_group_id: &str) -> Result<f64> {
        let sql = "select count(*) as \"count\" from \"testingGroupMembers\" where \"testingGroupId\" = $1::uuid";
        let MemberCount { count } = self.db.query(sql, &[testing_group_id.into()]).await?.take_first_or_throw()?;
        Ok(to_number(&count))
    }

    pub async fn add_members(
        &self,
        testing_group_id: &str,
        user_ids: Vec<String>,
        added_by: &str,
    ) -> Result<Vec<String>> {
        if user_ids.is_empty() {
            return Ok(Vec::new());
        }
        let member = |user_id: String| {
            let mut columns = Columns::default();
            columns.set("testingGroupId", testing_group_id).set("userId", user_id).set("addedBy", added_by);
            columns
        };
        let mut sql = Sql::insert_rows("testingGroupMembers", user_ids.into_iter().map(member).collect());
        sql.push(" on conflict (\"testingGroupId\", \"userId\") do nothing returning \"userId\"");
        let added: Vec<MemberId> = self.db.run(&sql).await?.collect()?;
        Ok(added.into_iter().map(|member| member.user_id).collect())
    }

    pub async fn remove_member(&self, testing_group_id: &str, user_id: &str) -> Result<bool> {
        let sql = "delete from \"testingGroupMembers\" where \"testingGroupId\" = $1::uuid and \"userId\" = $2::uuid";
        Ok(self.db.query(sql, &[testing_group_id.into(), user_id.into()]).await?.affected() > 0)
    }

    pub async fn existing_ids(&self, ids: &[String]) -> Result<Vec<String>> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut sql = Sql::new("select \"id\" from \"testingGroups\"");
        sql.filter_in("id", ids);
        let existing: Vec<GroupId> = self.db.run(&sql).await?.collect()?;
        Ok(existing.into_iter().map(|group| group.id).collect())
    }

    pub async fn get_users(&self, ids: &[String]) -> Result<Vec<TestingGroupCandidate>> {
        let mut sql = Sql::new("select \"id\", \"email\", \"disabled\" from \"users\"");
        sql.filter_in("id", ids);
        self.db.run(&sql).await?.collect()
    }

    pub async fn list_links(&self, testing_group_id: &str) -> Result<Vec<TestingGroupInviteLink>> {
        let sql = "select * from \"testingGroupInviteLinks\" where \"testingGroupId\" = $1::uuid \
             order by \"createdAt\" desc";
        self.db.query(sql, &[testing_group_id.into()]).await?.collect()
    }

    pub async fn get_link(&self, testing_group_id: &str, id: &str) -> Result<Option<TestingGroupInviteLink>> {
        let sql = "select * from \"testingGroupInviteLinks\" \
             where \"testingGroupId\" = $1::uuid and \"id\" = $2::uuid";
        self.db.query(sql, &[testing_group_id.into(), id.into()]).await?.take_first()
    }

    pub async fn create_link(&self, link: NewTestingGroupInviteLink) -> Result<TestingGroupInviteLink> {
        let mut sql = Sql::insert_into("testingGroupInviteLinks", |columns| {
            columns.set_defined("id", link.id.defined());
            columns.set("testingGroupId", link.testing_group_id);
            columns.set_defined("label", link.label.defined());
            columns.set("token", link.token);
            columns.set_defined("maxUses", link.max_uses.defined());
            columns.set_defined("uses", link.uses.defined());
            columns.set_defined("expiresAt", link.expires_at.defined());
            columns.set_defined("revokedAt", link.revoked_at.defined());
            columns.set("createdBy", link.created_by);
            columns.set_defined("createdAt", link.created_at.defined());
        });
        sql.push(" returning *");
        self.db.run(&sql).await?.take_first_or_throw()
    }

    pub async fn revoke_link(&self, id: &str) -> Result<()> {
        let sql = "update \"testingGroupInviteLinks\" set \"revokedAt\" = $1 \
             where \"id\" = $2::uuid and \"revokedAt\" is null";
        self.db.query(sql, &[self.ctx.now().into(), id.into()]).await.map(|_| ())
    }

    pub async fn get_usable_link(&self, token: &str) -> Result<Option<TestingGroupInvitation>> {
        const SQL: &str = concat!(
            "select \"testingGroups\".\"id\", \"testingGroups\".\"name\", \"testingGroups\".\"description\" \
             from \"testingGroupInviteLinks\" inner join \"testingGroups\" \
             on \"testingGroups\".\"id\" = \"testingGroupInviteLinks\".\"testingGroupId\" \
             where \"testingGroupInviteLinks\".\"token\" = $1 and ",
            usable_link!()
        );
        self.db.query(SQL, &[token.into()]).await?.take_first()
    }

    pub async fn join(&self, token: &str, user_id: &str) -> Result<TestingGroupJoinResult> {
        self.db.in_transaction(async |transaction| join(&transaction, token, user_id).await).await
    }

    pub async fn list_for_user(&self, user_id: &str) -> Result<Vec<JoinedTestingGroup>> {
        let sql = "select \"testingGroups\".\"id\", \"testingGroups\".\"name\", \"testingGroups\".\"stage\", \
             \"testingGroups\".\"flags\", \"testingGroupMembers\".\"createdAt\" as \"joinedAt\" \
             from \"testingGroupMembers\" \
             inner join \"testingGroups\" on \"testingGroups\".\"id\" = \"testingGroupMembers\".\"testingGroupId\" \
             where \"testingGroupMembers\".\"userId\" = $1::uuid order by \"testingGroups\".\"name\" asc";
        self.db.query(sql, &[user_id.into()]).await?.collect()
    }
}

async fn join(transaction: &Db, token: &str, user_id: &str) -> Result<TestingGroupJoinResult> {
    const LOCK: &str = concat!(
        "select \"id\", \"testingGroupId\" from \"testingGroupInviteLinks\" where \"token\" = $1 and ",
        usable_link!(),
        " for update"
    );
    let Some(link) = transaction.query(LOCK, &[token.into()]).await?.take_first::<UsableLink>()? else {
        return Ok(TestingGroupJoinResult::Invalid);
    };

    let add = "insert into \"testingGroupMembers\" (\"testingGroupId\", \"userId\", \"inviteLinkId\", \"addedBy\") \
         values ($1, $2, $3, $4) on conflict (\"testingGroupId\", \"userId\") do nothing returning \"id\"";
    let member = [link.testing_group_id.into(), user_id.into(), (&link.id).into(), "invite-link".into()];
    if transaction.query(add, &member).await?.first().is_none() {
        return Ok(TestingGroupJoinResult::AlreadyMember);
    }

    let count_use = "update \"testingGroupInviteLinks\" set \"uses\" = \"uses\" + $1 where \"id\" = $2";
    transaction.query(count_use, &[1.into(), link.id.into()]).await?;
    Ok(TestingGroupJoinResult::Joined)
}
