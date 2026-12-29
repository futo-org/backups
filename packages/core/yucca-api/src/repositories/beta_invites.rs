use component::{Result, Row, component};
use db::Db;
use js_compat::to_number;

use crate::schema::enums::BackupStatus;

#[derive(Row)]
struct AccountCount {
    count: String,
}

#[component]
pub struct BetaInvitesRepository {
    db: Db,
}

#[component]
impl BetaInvitesRepository {
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    /// During beta, non-FUTO accounts are assumed to have been invited.
    pub async fn get_backed_up_account_count(&self) -> Result<f64> {
        let sql = "select count(*) as \"count\" from \"users\" where lower(\"users\".\"email\") not like $1 \
             and lower(\"users\".\"email\") not like $2 and exists (select \"repositories\".\"id\" \
             from \"repositories\" inner join \"repositoryMetricsHistory\" \
             on \"repositoryMetricsHistory\".\"repositoryId\" = \"repositories\".\"id\" \
             where \"repositories\".\"userId\" = \"users\".\"id\" \
             and \"repositoryMetricsHistory\".\"backupStatus\" = $3)";
        let params = db::params!["%@futo.org", "%@futo.tech", BackupStatus::Complete.as_str()];
        let AccountCount { count } = self.db.query(sql, &params).await?.take_first_or_throw()?;
        Ok(to_number(&count))
    }
}
