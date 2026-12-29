use component::{Ctx, Maybe, Model, Rest, Result, Row, component};
use db::{Db, Sql, SqlParam};
use js_compat::{JsDate, to_number};

use crate::repositories::user::{TestingGroupScope, UserFeatureOverride, feature_columns};

macro_rules! columns {
    () => {
        "\"id\", \"name\", \"prefix\", \"scopes\", \"expiresAt\", \"createdAt\", \"lastUsedAt\", \"lastUsedIp\""
    };
}

const RETURNING_COLUMNS: &str = concat!(" returning ", columns!());

#[derive(Clone, Debug, Default, Model)]
pub struct NewApiToken {
    pub id: Maybe<String>,
    pub user_id: String,
    pub name: String,
    pub token_hash: String,
    pub prefix: String,
    pub scopes: Vec<String>,
    pub expires_at: Maybe<JsDate>,
    pub created_at: Maybe<JsDate>,
    pub last_used_at: Maybe<JsDate>,
    pub last_used_ip: Maybe<String>,
}

#[derive(Clone, Debug, Default, Model)]
pub struct ApiTokenSecret {
    pub token_hash: String,
    pub prefix: String,
    pub expires_at: Maybe<JsDate>,
}

#[derive(Clone, Debug, Model, Row)]
pub struct ApiTokenSummary {
    pub id: String,
    pub name: String,
    pub prefix: String,
    pub scopes: Vec<String>,
    pub expires_at: Option<JsDate>,
    pub created_at: JsDate,
    pub last_used_at: Option<JsDate>,
    pub last_used_ip: Option<String>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Row)]
pub struct ApiTokenUser {
    pub id: String,
    pub name: String,
    pub email: String,
    pub api_token_id: String,
    pub scopes: Vec<String>,
    pub expires_at: Option<JsDate>,
    pub last_used_at: Option<JsDate>,
    pub last_used_ip: Option<String>,
    pub feature_overrides: Vec<UserFeatureOverride>,
    pub testing_groups: Vec<TestingGroupScope>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model)]
pub struct RotatedApiToken {
    pub token: ApiTokenSummary,
    pub previous_token_hash: String,
}

#[derive(Row)]
struct TokenCount {
    count: String,
}

#[derive(Row)]
struct TokenHash {
    token_hash: String,
}

#[component]
pub struct ApiTokenRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl ApiTokenRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn create_within_limit(&self, token: NewApiToken, limit: f64) -> Result<Option<ApiTokenSummary>> {
        self.db.in_transaction(async |transaction| create_within_limit(&transaction, token, limit).await).await
    }

    pub async fn get_by_user(&self, user_id: &str) -> Result<Vec<ApiTokenSummary>> {
        const SQL: &str = concat!(
            "select ",
            columns!(),
            " from \"apiTokens\" where \"userId\" = $1 order by \"createdAt\" desc, \"id\""
        );
        self.db.query(SQL, &[user_id.into()]).await?.collect()
    }

    pub async fn get_by_hash(&self, token_hash: &str) -> Result<Option<ApiTokenUser>> {
        const SQL: &str = concat!(
            "select \"users\".\"id\", \"users\".\"name\", \"users\".\"email\", \
             \"apiTokens\".\"id\" as \"apiTokenId\", \"apiTokens\".\"scopes\", \"apiTokens\".\"expiresAt\", \
             \"apiTokens\".\"lastUsedAt\", \"apiTokens\".\"lastUsedIp\", ",
            feature_columns!(),
            " from \"apiTokens\" inner join \"users\" on \"users\".\"id\" = \"apiTokens\".\"userId\" \
             where \"apiTokens\".\"tokenHash\" = $1 and \"users\".\"disabled\" = $2"
        );
        self.db.query(SQL, &[token_hash.into(), false.into()]).await?.take_first()
    }

    pub async fn touch(&self, id: &str, #[js(null)] last_used_ip: Option<&str>) -> Result<()> {
        let sql = "update \"apiTokens\" set \"lastUsedAt\" = $1, \"lastUsedIp\" = $2 where \"id\" = $3";
        self.db.query(sql, &[self.ctx.now().into(), last_used_ip.into(), id.into()]).await.map(|_| ())
    }

    pub async fn rename_owned(&self, user_id: &str, id: &str, name: &str) -> Result<Option<ApiTokenSummary>> {
        const SQL: &str = concat!(
            "update \"apiTokens\" set \"name\" = $1 where \"id\" = $2 and \"userId\" = $3 returning ",
            columns!()
        );
        self.db.query(SQL, &[name.into(), id.into(), user_id.into()]).await?.take_first()
    }

    pub async fn rotate_owned(
        &self,
        user_id: &str,
        id: &str,
        secret: ApiTokenSecret,
    ) -> Result<Option<RotatedApiToken>> {
        self.db.in_transaction(async |transaction| rotate_owned(&transaction, user_id, id, secret).await).await
    }

    pub async fn delete_owned(&self, user_id: &str, id: &str) -> Result<Option<String>> {
        let sql = "delete from \"apiTokens\" where \"id\" = $1 and \"userId\" = $2 returning \"tokenHash\"";
        let deleted: Option<TokenHash> = self.db.query(sql, &[id.into(), user_id.into()]).await?.take_first()?;
        Ok(deleted.map(|row| row.token_hash))
    }
}

async fn create_within_limit(transaction: &Db, token: NewApiToken, limit: f64) -> Result<Option<ApiTokenSummary>> {
    let user_id = [SqlParam::from(&token.user_id)];
    transaction.query("select \"id\" from \"users\" where \"id\" = $1 for update", &user_id).await?;

    let count = "select count(*) as \"count\" from \"apiTokens\" where \"userId\" = $1";
    let TokenCount { count } = transaction.query(count, &user_id).await?.take_first_or_throw()?;
    if to_number(&count) >= limit {
        return Ok(None);
    }

    let mut sql = Sql::insert_into("apiTokens", |columns| {
        columns.set_defined("id", token.id.defined());
        columns.set("userId", token.user_id);
        columns.set("name", token.name);
        columns.set("tokenHash", token.token_hash);
        columns.set("prefix", token.prefix);
        columns.set("scopes", SqlParam::array(token.scopes));
        columns.set_defined("expiresAt", token.expires_at.defined());
        columns.set_defined("createdAt", token.created_at.defined());
        columns.set_defined("lastUsedAt", token.last_used_at.defined());
        columns.set_defined("lastUsedIp", token.last_used_ip.defined());
    });
    sql.push(RETURNING_COLUMNS);
    transaction.run(&sql).await?.take_first_or_throw().map(Some)
}

async fn rotate_owned(
    transaction: &Db,
    user_id: &str,
    id: &str,
    secret: ApiTokenSecret,
) -> Result<Option<RotatedApiToken>> {
    let find = "select \"tokenHash\" from \"apiTokens\" where \"id\" = $1 and \"userId\" = $2 for update";
    let previous: Option<TokenHash> = transaction.query(find, &[id.into(), user_id.into()]).await?.take_first()?;
    let Some(previous) = previous else {
        return Ok(None);
    };

    let mut sql = Sql::update("apiTokens", |columns| {
        columns.set("tokenHash", secret.token_hash);
        columns.set("prefix", secret.prefix);
        columns.set_defined("expiresAt", secret.expires_at.defined());
        columns.set("lastUsedAt", SqlParam::Null);
        columns.set("lastUsedIp", SqlParam::Null);
    });
    sql.filter_eq("id", id).push(RETURNING_COLUMNS);
    let token = transaction.run(&sql).await?.take_first_or_throw()?;
    Ok(Some(RotatedApiToken { token, previous_token_hash: previous.token_hash }))
}
