use component::{Ctx, Maybe, Model, Rest, Result, Row, component};
use db::{Columns, Db, FromRow, Sql};

use crate::schema::enums::BackupNotificationFrequency;

#[derive(Clone, Copy, Debug, Model, PartialEq, Row)]
pub struct BackupNotificationPreferences {
    pub on_success: bool,
    pub on_warning: bool,
    pub on_failure: bool,
    pub frequency: BackupNotificationFrequency,
    pub on_overdue: bool,
    pub overdue_grace_hours: f64,
}

#[derive(Clone, Copy, Debug, Model, PartialEq)]
pub struct BackupNotificationPreferencesUpdate {
    pub on_success: bool,
    pub on_warning: bool,
    pub on_failure: bool,
    pub frequency: BackupNotificationFrequency,
    pub on_overdue: Maybe<bool>,
    pub overdue_grace_hours: Maybe<f64>,
}

impl BackupNotificationPreferencesUpdate {
    fn fill(self, columns: &mut Columns) {
        columns.set("onSuccess", self.on_success);
        columns.set("onWarning", self.on_warning);
        columns.set("onFailure", self.on_failure);
        columns.set("frequency", self.frequency.as_str());
        columns.set_defined("onOverdue", self.on_overdue.defined());
        columns.set_defined("overdueGraceHours", self.overdue_grace_hours.defined());
    }
}

#[derive(Clone, Debug, Model, Row)]
pub struct ConnectionOverrides {
    pub id: String,
    pub name: String,
    #[model(rename = "type")]
    pub kind: String,
    pub on_success: Option<bool>,
    pub on_warning: Option<bool>,
    pub on_failure: Option<bool>,
    pub frequency: Option<BackupNotificationFrequency>,
    pub on_overdue: Option<bool>,
    pub overdue_grace_hours: Option<f64>,
    pub reports_schedule: bool,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Model, Row)]
pub struct BackupNotificationRecipient {
    pub repository_name: String,
    pub connection_name: String,
    pub email: String,
    pub disabled: bool,
    pub on_success: Option<bool>,
    pub on_warning: Option<bool>,
    pub on_failure: Option<bool>,
    pub frequency: Option<BackupNotificationFrequency>,
    pub on_overdue: Option<bool>,
    #[model(rest)]
    pub rest: Rest,
}

#[component]
pub struct BackupNotificationRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl BackupNotificationRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn get_defaults(&self, user_id: &str) -> Result<Option<BackupNotificationPreferences>> {
        let sql = "select \"onSuccess\", \"onWarning\", \"onFailure\", \"frequency\", \"onOverdue\", \
             \"overdueGraceHours\" from \"backupNotificationPreferences\" where \"userId\" = $1";
        self.db.query(sql, &[user_id.into()]).await?.first().map(BackupNotificationPreferences::from_row).transpose()
    }

    pub async fn save_defaults(&self, user_id: &str, preferences: BackupNotificationPreferencesUpdate) -> Result<()> {
        self.save("backupNotificationPreferences", "userId", user_id, preferences).await
    }

    async fn save(
        &self,
        table: &str,
        owner: &'static str,
        id: &str,
        preferences: BackupNotificationPreferencesUpdate,
    ) -> Result<()> {
        let mut sql = Sql::insert_into(table, |columns| {
            columns.set(owner, id);
            preferences.fill(columns);
        });
        sql.push(" on conflict (").ident(owner).push(") do update set ").assign(|columns| {
            preferences.fill(columns);
            columns.set("updatedAt", self.ctx.now());
        });
        self.db.run(&sql).await.map(|_| ())
    }

    pub async fn get_connection_overrides(&self, user_id: &str) -> Result<Vec<ConnectionOverrides>> {
        const OVERRIDES: &str = "select \"connections\".\"id\", \"connections\".\"name\", \"connections\".\"type\", \
             \"overrides\".\"onSuccess\", \"overrides\".\"onWarning\", \"overrides\".\"onFailure\", \
             \"overrides\".\"frequency\", \"overrides\".\"onOverdue\", \"overrides\".\"overdueGraceHours\", \
             exists (select from \"repositories\" \
             inner join \"repositorySchedules\" on \"repositorySchedules\".\"repositoryId\" = \"repositories\".\"id\" \
             where \"repositories\".\"connectionId\" = \"connections\".\"id\") as \"reportsSchedule\" \
             from \"connections\" left join \"connectionBackupNotificationPreferences\" as \"overrides\" \
             on \"overrides\".\"connectionId\" = \"connections\".\"id\" where \"connections\".\"userId\" = $1 \
             order by \"connections\".\"createdAt\" asc, \"connections\".\"id\" asc";
        self.db.query(OVERRIDES, &[user_id.into()]).await?.collect()
    }

    pub async fn save_connection_override(
        &self,
        connection_id: &str,
        preferences: BackupNotificationPreferencesUpdate,
    ) -> Result<()> {
        self.save("connectionBackupNotificationPreferences", "connectionId", connection_id, preferences).await
    }

    pub async fn delete_connection_override(&self, connection_id: &str) -> Result<()> {
        let sql = "delete from \"connectionBackupNotificationPreferences\" where \"connectionId\" = $1";
        self.db.query(sql, &[connection_id.into()]).await.map(|_| ())
    }

    pub async fn get_recipient(&self, repository_id: &str) -> Result<Option<BackupNotificationRecipient>> {
        const RECIPIENT: &str = "select \"repositories\".\"name\" as \"repositoryName\", \
             \"connections\".\"name\" as \"connectionName\", \"users\".\"email\", \"users\".\"disabled\", \
             coalesce(\"overrides\".\"onSuccess\", \"defaults\".\"onSuccess\") as \"onSuccess\", \
             coalesce(\"overrides\".\"onWarning\", \"defaults\".\"onWarning\") as \"onWarning\", \
             coalesce(\"overrides\".\"onFailure\", \"defaults\".\"onFailure\") as \"onFailure\", \
             coalesce(\"overrides\".\"frequency\", \"defaults\".\"frequency\") as \"frequency\", \
             coalesce(\"overrides\".\"onOverdue\", \"defaults\".\"onOverdue\") as \"onOverdue\" from \"repositories\" \
             inner join \"connections\" on \"connections\".\"id\" = \"repositories\".\"connectionId\" \
             inner join \"users\" on \"users\".\"id\" = \"repositories\".\"userId\" \
             left join \"connectionBackupNotificationPreferences\" as \"overrides\" \
             on \"overrides\".\"connectionId\" = \"connections\".\"id\" \
             left join \"backupNotificationPreferences\" as \"defaults\" \
             on \"defaults\".\"userId\" = \"users\".\"id\" where \"repositories\".\"id\" = $1";
        let recipient = self.db.query(RECIPIENT, &[repository_id.into()]).await?;
        recipient.first().map(BackupNotificationRecipient::from_row).transpose()
    }
}
