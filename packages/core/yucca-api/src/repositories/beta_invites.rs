use component::{Result, component};
use db::Db;

use crate::schema::enums::BackupStatus;
use crate::utils::rows::RowsExt;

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
        self.db.query(sql, &params).await?.count()
    }
}
