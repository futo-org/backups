use async_trait::async_trait;
use component::{Callback, Ctx, Foreign, FromJs, Maybe, Model, Rest, Result, Row, ToJs, component};
use db::{Db, Sql, SqlParam};
use js_compat::{JsDate, JsValue};

use crate::dto::pagination::SortOrder;
use crate::repositories::billing_account::BillingAccountRepository;
use crate::repositories::connection::NewAuditEntry;
use crate::repositories::discord::DiscordRepository;
use crate::repositories::invite_code::InviteCodeRepository;
use crate::repositories::repository::RepositoryRepository;
use crate::repositories::user_allowlist::UserAllowlistRepository;
use crate::schema::tables::user::User;
use crate::utils::database::containing;
use crate::utils::pagination::{CursorPage, to_cursor_page};
use crate::utils::rows::RowsExt;
use crate::utils::sub_remap::{SubRemapPlan, SubStore};

pub use backups_shared::features::TestingGroupScope;

macro_rules! feature_columns {
    () => {
        "(select coalesce(json_agg(agg), '[]') from (select \"flag\", \"value\" from \"userFeatureFlagOverride\" \
         where \"userFeatureFlagOverride\".\"userId\" = \"users\".\"id\") as agg) as \"featureOverrides\", \
         (select coalesce(json_agg(agg), '[]') from (select \"testingGroups\".\"stage\", \"testingGroups\".\"flags\" \
         from \"testingGroupMembers\" \
         inner join \"testingGroups\" on \"testingGroups\".\"id\" = \"testingGroupMembers\".\"testingGroupId\" \
         where \"testingGroupMembers\".\"userId\" = \"users\".\"id\") as agg) as \"testingGroups\""
    };
}

pub(super) use feature_columns;

#[derive(Clone, Debug, Default, Model)]
pub struct NewUser {
    pub id: Maybe<String>,
    pub sub: String,
    pub name: String,
    pub email: String,
    pub disabled: Maybe<bool>,
    pub created_at: Maybe<JsDate>,
    pub deletion_requested_at: Maybe<JsDate>,
}

#[derive(Clone, Debug, Default, Model)]
pub struct UserUpdate {
    pub sub: Maybe<String>,
    pub name: Maybe<String>,
    pub email: Maybe<String>,
    pub disabled: Maybe<bool>,
    pub deletion_requested_at: Maybe<JsDate>,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
pub enum UserSortField {
    CreatedAt,
    Email,
}

#[derive(Clone, Debug, Model)]
pub struct UserListOptions {
    #[model(optional)]
    pub cursor: Option<String>,
    pub limit: f64,
    #[model(optional)]
    pub q: Option<String>,
    pub sort: UserSortField,
    pub order: SortOrder,
}

#[derive(Clone, Copy, Debug, Model)]
pub struct UserStatsPeriods {
    pub week: JsDate,
    pub month: JsDate,
}

#[derive(Clone, Debug, Model, Row)]
pub struct UserStats {
    pub total: String,
    pub disabled: String,
    pub created_last_week: String,
    pub created_last_month: String,
}

#[derive(Clone, Debug, Model, Row)]
pub struct UserIdentity {
    pub id: String,
    pub sub: String,
    pub name: String,
    pub email: String,
    pub disabled: bool,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Row)]
pub struct UserStatus {
    pub id: String,
    pub disabled: bool,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Row)]
pub struct UserId {
    pub id: String,
}

#[derive(Clone, Debug, Model, PartialEq, Row)]
pub struct UserFeatureOverride {
    pub flag: String,
    pub value: bool,
}

#[derive(Clone, Debug, Model, Row)]
pub struct SessionUser {
    pub id: String,
    pub sub: String,
    pub name: String,
    pub email: String,
    pub session_id: String,
    pub connection_id: Option<String>,
    pub session_last_seen_at: Option<JsDate>,
    pub session_last_seen_ip: Option<String>,
    pub connection_last_seen_at: Option<JsDate>,
    pub feature_overrides: Vec<UserFeatureOverride>,
    pub testing_groups: Vec<TestingGroupScope>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model)]
#[model(bridge)]
pub struct RegistrationRepositories {
    pub user: UserRepository,
    pub allowlist: UserAllowlistRepository,
    pub invite_code: InviteCodeRepository,
    pub discord: DiscordRepository,
    pub billing_account: BillingAccountRepository,
}

impl RegistrationRepositories {
    fn new(ctx: &Ctx, transaction: &Db) -> Self {
        Self {
            user: UserRepository::new(ctx.clone(), transaction.clone()),
            allowlist: UserAllowlistRepository::new(transaction.clone()),
            invite_code: InviteCodeRepository::new(ctx.clone(), transaction.clone()),
            discord: DiscordRepository::new(ctx.clone(), transaction.clone()),
            billing_account: BillingAccountRepository::new(ctx.clone(), transaction.clone()),
        }
    }
}

#[derive(Clone, Debug)]
pub enum RegisteredUser {
    Known(UserStatus),
    Created(User),
}

impl ToJs for RegisteredUser {
    fn to_js(&self) -> JsValue {
        match self {
            Self::Known(user) => user.to_js(),
            Self::Created(user) => user.to_js(),
        }
    }
}

impl FromJs for RegisteredUser {
    fn from_js(value: JsValue) -> Result<Self> {
        match value.get("sub") {
            Some(_) => User::from_js(value).map(Self::Created),
            None => UserStatus::from_js(value).map(Self::Known),
        }
    }
}

#[derive(Clone, Debug, Model)]
pub struct RegistrationUser {
    #[model(flatten)]
    pub user: RegisteredUser,
    #[model(optional)]
    pub joined_family: Option<bool>,
}

impl RegistrationUser {
    pub fn id(&self) -> &str {
        match &self.user {
            RegisteredUser::Known(user) => &user.id,
            RegisteredUser::Created(user) => &user.id,
        }
    }
}

impl From<RegisteredUser> for RegistrationUser {
    fn from(user: RegisteredUser) -> Self {
        Self { user, joined_family: None }
    }
}

pub type Registration = Callback<(RegistrationRepositories,), Foreign<RegistrationUser>>;
pub type UserTransaction = Callback<(UserRepository,), SubRemapPlan>;

#[component]
pub struct UserRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl UserRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn with_registration(&self, sub: &str, operation: Registration) -> Result<Foreign<RegistrationUser>> {
        let lock = format!("registration:{sub}");
        let register = async |transaction: Db| {
            transaction.xact_lock(&lock).await?;
            operation.call((RegistrationRepositories::new(&self.ctx, &transaction),)).await
        };
        self.db.in_transaction_retrying_deadlocks(register).await
    }

    pub async fn create(&self, user: NewUser) -> Result<Foreign<User>> {
        let mut sql = Sql::insert_into("users", |columns| {
            columns.set_defined("id", user.id.defined());
            columns.set("sub", user.sub);
            columns.set("name", user.name);
            columns.set("email", user.email);
            columns.set_defined("disabled", user.disabled.defined());
            columns.set_defined("createdAt", user.created_at.defined());
            columns.set_defined("deletionRequestedAt", user.deletion_requested_at.defined());
        });
        sql.push(" returning *");
        self.db.run(&sql).await?.take_first_or_throw::<User>().map(Foreign::from)
    }

    pub async fn get_by_id(&self, id: &str) -> Result<Option<UserIdentity>> {
        let sql = "select \"id\", \"sub\", \"name\", \"email\", \"disabled\" from \"users\" where \"id\" = $1";
        self.db.query(sql, &[id.into()]).await?.take_first()
    }

    pub async fn get(&self, id: &str) -> Result<User> {
        self.db.query("select * from \"users\" where \"id\" = $1", &[id.into()]).await?.take_first_or_throw()
    }

    pub async fn list(&self, options: UserListOptions) -> Result<CursorPage<User>> {
        let UserListOptions { cursor, limit, q, sort, order } = options;
        let rows = self.db.run(&list_users(cursor, limit, q, sort, order)).await?.collect()?;
        to_cursor_page(rows, limit, "id", |user: &User| user.id.clone())
    }

    pub async fn stats(&self, since: UserStatsPeriods) -> Result<UserStats> {
        let sql = "select count(*) as \"total\", count(*) filter(where \"disabled\" = $1) as \"disabled\", \
             count(*) filter(where \"createdAt\" >= $2) as \"createdLastWeek\", \
             count(*) filter(where \"createdAt\" >= $3) as \"createdLastMonth\" from \"users\"";
        self.db.query(sql, &[true.into(), since.week.into(), since.month.into()]).await?.take_first_or_throw()
    }

    pub async fn has_repositories(&self, user_id: &str) -> Result<bool> {
        let sql = "select \"id\" from \"repositories\" where \"userId\" = $1 limit $2";
        Ok(self.db.query(sql, &[user_id.into(), 1.into()]).await?.first().is_some())
    }

    pub async fn has_open_billing(&self, user_id: &str) -> Result<bool> {
        let sql = "select \"billingCustomers\".\"id\" from \"billingCustomers\" \
             where \"billingCustomers\".\"userId\" = $1 and (exists (select from \"billingSubscriptions\" \
             where \"billingSubscriptions\".\"billingCustomerId\" = \"billingCustomers\".\"id\" \
             and \"billingSubscriptions\".\"endedAt\" is null) or exists (select from \"billingCheckouts\" \
             where \"billingCheckouts\".\"billingCustomerId\" = \"billingCustomers\".\"id\" \
             and \"billingCheckouts\".\"expiresAt\" > $2)) limit $3";
        let params = [user_id.into(), self.ctx.now().into(), 1.into()];
        Ok(self.db.query(sql, &params).await?.first().is_some())
    }

    pub async fn get_by_sub(&self, sub: &str) -> Result<Option<Foreign<UserStatus>>> {
        let sql = "select \"id\", \"disabled\" from \"users\" where \"sub\" = $1";
        Ok(self.db.query(sql, &[sub.into()]).await?.take_first::<UserStatus>()?.map(Foreign::from))
    }

    pub async fn get_by_access_token(&self, access_token: &str) -> Result<Option<SessionUser>> {
        const SQL: &str = concat!(
            "select \"users\".\"id\", \"users\".\"sub\", \"users\".\"name\", \"users\".\"email\", \
             \"sessions\".\"id\" as \"sessionId\", \"sessions\".\"connectionId\" as \"connectionId\", \
             \"sessions\".\"lastSeenAt\" as \"sessionLastSeenAt\", \
             \"sessions\".\"lastSeenIp\" as \"sessionLastSeenIp\", \
             \"connections\".\"lastSeenAt\" as \"connectionLastSeenAt\", ",
            feature_columns!(),
            " from \"sessions\" inner join \"users\" on \"users\".\"id\" = \"sessions\".\"userId\" \
             left join \"connections\" on \"connections\".\"id\" = \"sessions\".\"connectionId\" \
             where \"accessToken\" = $1 and \"users\".\"disabled\" = $2"
        );
        self.db.query(SQL, &[access_token.into(), false.into()]).await?.take_first()
    }

    pub async fn get_feature_overrides(&self, user_id: &str) -> Result<Vec<UserFeatureOverride>> {
        let sql = "select \"flag\", \"value\" from \"userFeatureFlagOverride\" where \"userId\" = $1";
        self.db.query(sql, &[user_id.into()]).await?.collect()
    }

    pub async fn get_testing_group_scopes(&self, user_id: &str) -> Result<Vec<TestingGroupScope>> {
        let sql = "select \"testingGroups\".\"stage\", \"testingGroups\".\"flags\" from \"testingGroupMembers\" \
             inner join \"testingGroups\" on \"testingGroups\".\"id\" = \"testingGroupMembers\".\"testingGroupId\" \
             where \"testingGroupMembers\".\"userId\" = $1";
        let scopes = self.db.query(sql, &[user_id.into()]).await?;
        scopes.into_objects().map(|scope| TestingGroupScope::from_js(scope.into())).collect()
    }

    pub async fn with_transaction(&self, operation: UserTransaction) -> Result<SubRemapPlan> {
        let users = |transaction| UserRepository::new(self.ctx.clone(), transaction);
        self.db.in_transaction(async |transaction| operation.call((users(transaction),)).await).await
    }

    pub async fn get_all_subs(&self) -> Result<Vec<String>> {
        self.db.query("select \"sub\" from \"users\" for update", &[]).await?.values("sub")
    }

    pub async fn update_sub(&self, from: &str, to: &str) -> Result<()> {
        let sql = "update \"users\" set \"sub\" = $1 where \"sub\" = $2";
        self.db.query(sql, &[to.into(), from.into()]).await.map(|_| ())
    }

    pub async fn update(&self, id: &str, user: UserUpdate) -> Result<Option<UserId>> {
        let mut sql = Sql::update("users", |columns| {
            columns.set_defined("sub", user.sub.defined());
            columns.set_defined("name", user.name.defined());
            columns.set_defined("email", user.email.defined());
            columns.set_defined("disabled", user.disabled.defined());
            columns.set_defined("deletionRequestedAt", user.deletion_requested_at.defined());
        });
        sql.filter_eq("id", id).push("::uuid returning \"id\"");
        self.db.run(&sql).await?.take_first()
    }

    pub async fn request_deletion(&self, id: &str, audit: NewAuditEntry) -> Result<()> {
        self.db.transaction(async |transaction| disable_account(&transaction, id, audit).await).await
    }

    pub async fn get_due_for_deletion(&self, requested_before: JsDate) -> Result<Vec<UserId>> {
        let sql = "select \"id\" from \"users\" where \"deletionRequestedAt\" <= $1 order by \"deletionRequestedAt\"";
        self.db.query(sql, &[requested_before.into()]).await?.collect()
    }

    pub async fn delete(&self, id: &str) -> Result<()> {
        self.db.transaction(async |transaction| self.delete_rows(&transaction, id).await).await
    }

    pub async fn delete_account(&self, id: &str, purged_repository_ids: &[String]) -> Result<()> {
        self.db
            .transaction(async |transaction| {
                if !purged_repository_ids.is_empty() {
                    self.delete_repositories(&transaction, purged_repository_ids).await?;
                }
                self.delete_rows(&transaction, id).await
            })
            .await
    }

    async fn delete_repositories(&self, transaction: &Db, ids: &[String]) -> Result<()> {
        let repositories = RepositoryRepository::new(self.ctx.clone(), transaction.clone());
        repositories.record_final_meter_readings(ids).await?;
        let mut sql = Sql::new("delete from \"repositories\"");
        sql.filter_in("id", ids);
        transaction.run(&sql).await.map(|_| ())
    }

    async fn delete_rows(&self, transaction: &Db, id: &str) -> Result<()> {
        let forget_claims =
            "update \"storageOfferClaims\" set \"emailTemplate\" = $1, \"emailDueAt\" = $2 where \"userId\" = $3";
        transaction.query(forget_claims, &[SqlParam::Null, SqlParam::Null, id.into()]).await?;
        transaction.query("delete from \"users\" where \"id\" = $1", &[id.into()]).await?;
        let end_memberships = "update \"billingAccountMemberHistory\" set \"leftAt\" = $1 \
             where (\"userId\" = $2 or \"ownerId\" = $3) and \"leftAt\" is null";
        transaction.query(end_memberships, &[self.ctx.now().into(), id.into(), id.into()]).await.map(|_| ())
    }
}

#[async_trait]
impl SubStore for UserRepository {
    async fn get_all_subs(&self) -> Result<Vec<String>> {
        self.get_all_subs().await
    }

    async fn update_sub(&self, from: &str, to: &str) -> Result<()> {
        self.update_sub(from, to).await
    }
}

fn list_users(cursor: Option<String>, limit: f64, q: Option<String>, sort: UserSortField, order: SortOrder) -> Sql {
    let (sort, direction) = (sort.as_str(), order.as_str());
    let mut sql = Sql::new("select * from \"users\"");
    if let Some(cursor) = cursor {
        let comparison = if order == SortOrder::Asc { ">" } else { "<" };
        sql.filter()
            .push(&format!(
                "(\"users\".\"{sort}\", \"users\".\"id\") {comparison} \
                 (select \"{sort}\", \"id\" from \"users\" where \"id\" = "
            ))
            .bind(cursor)
            .push(")");
    }
    if let Some(q) = q {
        let pattern = containing(&q);
        sql.filter().push("(\"email\" ilike ").bind(&pattern).push(" or \"name\" ilike ").bind(&pattern);
        sql.push(" or \"sub\" = ").bind(q).push(")");
    }
    sql.push(&format!(" order by \"{sort}\" {direction}, \"id\" {direction}")).limit(limit + 1.0);
    sql
}

async fn disable_account(transaction: &Db, id: &str, audit: NewAuditEntry) -> Result<()> {
    let disable = "update \"users\" set \"disabled\" = $1, \
         \"deletionRequestedAt\" = coalesce(\"deletionRequestedAt\", now()) where \"id\" = $2";
    transaction.query(disable, &[true.into(), id.into()]).await?;
    transaction.query("delete from \"sessions\" where \"userId\" = $1", &[id.into()]).await?;
    let record = "insert into \"auditLog\" (\"action\", \"userId\", \"detail\") values ($1, $2, $3)";
    let entry = [audit.action.into(), audit.user_id.into(), SqlParam::json(&audit.detail)?];
    transaction.query(record, &entry).await.map(|_| ())
}
