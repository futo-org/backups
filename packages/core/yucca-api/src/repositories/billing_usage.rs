use component::{FromJs, JsMap, JsSet, Maybe, Model, Rest, Result, Row, ToJs, component};
use db::{Db, FromRow, Rows, Sql, SqlParam, params};
use futures::try_join;
use js_compat::{JsDate, JsValue, Zone, parse_date};

use crate::schema::enums::BillingStatus;
use crate::schema::tables::billing_usage_record::BillingUsageRecord;
use crate::types::billing::{
    BillingSubscriptionToRecord, RepositoryReading, SubscriptionStatusChange, UnreportedUsage, UsageRecord,
};
use crate::utils::js;
use crate::utils::rows::RowsExt;
use crate::utils::usage_math::{start_of_utc_day, to_usage_record, to_utc_day};

#[derive(Clone, Debug, Default, Model)]
pub struct NewUsageRecord<Day = String> {
    pub id: Maybe<String>,
    pub billing_subscription_id: String,
    pub day: Day,
    pub user_ids: Vec<String>,
    pub billable_bytes: f64,
    pub entitled: Maybe<bool>,
    pub megabyte_months: f64,
    pub unit_amount_decimal: String,
    pub currency: String,
    pub reported_at: Maybe<JsDate>,
    pub report_attempts: Maybe<f64>,
    pub last_report_error: Maybe<String>,
    pub created_at: Maybe<JsDate>,
}

impl<Day> NewUsageRecord<Day> {
    pub fn insert_on(self, day: JsDate) -> Sql {
        let mut sql = Sql::insert_into("billingUsageRecords", |columns| {
            columns.set_defined("id", self.id.defined());
            columns.set("billingSubscriptionId", self.billing_subscription_id);
            columns.set("userIds", SqlParam::array(self.user_ids));
            columns.set("billableBytes", self.billable_bytes);
            columns.set_defined("entitled", self.entitled.defined());
            columns.set("megabyteMonths", self.megabyte_months);
            columns.set("unitAmountDecimal", self.unit_amount_decimal);
            columns.set("currency", self.currency);
            columns.set_defined("reportedAt", self.reported_at.defined());
            columns.set_defined("reportAttempts", self.report_attempts.defined());
            columns.set_defined("lastReportError", self.last_report_error.defined());
            columns.set_defined("createdAt", self.created_at.defined());
            columns.set("day", day);
        });
        sql.push(" on conflict (\"billingSubscriptionId\", \"day\") do nothing");
        sql
    }
}

#[derive(Clone, Debug, Model, Row)]
pub struct FamilyStay {
    pub user_id: String,
    pub owner_id: String,
    pub joined_at: JsDate,
    pub left_at: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}

#[derive(Clone, Debug, Default, Model)]
pub struct RepositoryReadings {
    pub opening: Vec<RepositoryReading>,
    pub during: Vec<RepositoryReading>,
}

#[derive(Model)]
struct StoredStatusChange {
    to_status: BillingStatus,
    from_status: Option<BillingStatus>,
    changed_at: String,
}

#[derive(Row)]
struct MeterReading {
    storage_cluster_code: String,
    timestamp: JsDate,
}

impl StoredStatusChange {
    fn parse(self) -> Result<SubscriptionStatusChange> {
        let changed_at = parse_date(&self.changed_at, &Zone::utc()).ok_or_else(js::invalid_date)?;
        Ok(SubscriptionStatusChange { to_status: self.to_status, from_status: self.from_status, changed_at })
    }
}

fn parse_status_changes(changes: &JsValue) -> Result<JsValue> {
    let changes = Vec::<StoredStatusChange>::from_js(changes.clone())?;
    changes.into_iter().map(|change| change.parse().map(ToJs::into_js)).collect::<Result<Vec<_>>>().map(Into::into)
}

fn parse_day(day: &JsValue) -> Result<JsValue> {
    Ok(Option::<JsDate>::from_js(day.clone())?.map(to_utc_day).into_js())
}

fn with_funding(mut record: BillingUsageRecord) -> UsageRecord {
    let funded = std::mem::take(&mut record.credit_funded).value().map(|funded| js::to_number(&funded));
    UsageRecord { funded: funded.filter(|funded| *funded > 0.0), ..to_usage_record(record) }
}

fn select_readings(distinct: &str, user_ids: &[String]) -> Sql {
    let mut sql = Sql::new("select ");
    sql.push(distinct).push(
        "\"repositoryMeterHistory\".\"repositoryId\", \"repositoryMeterHistory\".\"connectionId\", \
         \"repositoryMeterHistory\".\"connectionType\", \"repositoryMeterHistory\".\"sizeBytes\", \
         \"repositoryMeterHistory\".\"objectCount\", \"repositoryMeterHistory\".\"timestamp\" \
         from \"repositoryMeterHistory\"",
    );
    sql.filter_in("repositoryMeterHistory.userId", user_ids);
    sql
}

fn between(sql: &mut Sql, from: JsDate, until: JsDate) {
    sql.filter().push("\"repositoryMeterHistory\".\"timestamp\" >= ").bind(from);
    sql.filter().push("\"repositoryMeterHistory\".\"timestamp\" < ").bind(until);
}

fn to_readings(rows: Rows) -> Result<Vec<RepositoryReading>> {
    rows.numbers(&["sizeBytes", "objectCount"]).collect()
}

#[component]
pub struct BillingUsageRepository {
    db: Db,
}

#[component]
impl BillingUsageRepository {
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    pub async fn create_usage_record(&self, record: NewUsageRecord) -> Result<()> {
        let day = start_of_utc_day(&record.day)?;
        let sql = record.insert_on(day);
        self.db.run(&sql).await.map(|_| ())
    }

    pub async fn get_subscriptions_to_record(&self, ended_since: JsDate) -> Result<Vec<BillingSubscriptionToRecord>> {
        const TO_RECORD: &str = "select \"billingSubscriptions\".*, \"billingCustomers\".\"userId\", \
             \"billingCustomers\".\"providerCustomerId\", (select coalesce(json_agg(agg), '[]') from \
             (select \"toStatus\", \"fromStatus\", \"changedAt\" from \"billingStatusChanges\" \
             where \"billingStatusChanges\".\"billingSubscriptionId\" = \"billingSubscriptions\".\"id\" \
             order by \"changedAt\" desc) as agg) as \"statusChanges\", \
             (select max(\"billingUsageRecords\".\"day\") as \"day\" from \"billingUsageRecords\" \
             where \"billingUsageRecords\".\"billingSubscriptionId\" = \"billingSubscriptions\".\"id\") \
             as \"lastRecordedDay\" from \"billingSubscriptions\" inner join \"billingCustomers\" \
             on \"billingCustomers\".\"id\" = \"billingSubscriptions\".\"billingCustomerId\" \
             where (\"billingSubscriptions\".\"endedAt\" is null or \"billingSubscriptions\".\"endedAt\" >= $1)";
        let rows = self.db.query(TO_RECORD, &[ended_since.into()]).await?;
        rows.replace("statusChanges", parse_status_changes)?.replace("lastRecordedDay", parse_day)?.collect()
    }

    pub async fn get_family_stays(&self, owner_id: &str, from: JsDate) -> Result<Vec<FamilyStay>> {
        let sql = "select \"userId\", \"ownerId\", \"joinedAt\", \"leftAt\" from \"billingAccountMemberHistory\" \
             where (\"userId\" = $1 or \"userId\" in (select \"stay\".\"userId\" \
             from \"billingAccountMemberHistory\" as \"stay\" where \"stay\".\"ownerId\" = $2 \
             and (\"stay\".\"leftAt\" is null or \"stay\".\"leftAt\" > $3))) \
             and (\"leftAt\" is null or \"leftAt\" > $4) order by \"joinedAt\"";
        self.db.query(sql, &params![owner_id, owner_id, from, from]).await?.collect()
    }

    pub async fn get_family_user_ids_during(&self, owner_id: &str, from: JsDate, until: JsDate) -> Result<Vec<String>> {
        let sql = "select distinct \"userId\" from \"billingAccountMemberHistory\" where \"ownerId\" = $1 \
             and \"userId\" != $2 and \"joinedAt\" < $3 and (\"leftAt\" is null or \"leftAt\" > $4)";
        let members = self.db.query(sql, &params![owner_id, owner_id, until, from]).await?;
        let mut user_ids = vec![owner_id.to_owned()];
        user_ids.extend(members.values::<String>("userId")?);
        Ok(user_ids)
    }

    pub async fn get_billed_user_ids(&self, day: &str) -> Result<JsSet<String>> {
        let sql = "select \"userIds\" from \"billingUsageRecords\" where \"day\" = $1 \
             union all select \"userIds\" from \"storageCreditDays\" \
             where \"day\" = $2 and \"usageRecordId\" is null and \"funded\" > $3";
        let day = start_of_utc_day(day)?;
        let records = self.db.query(sql, &params![day, day, 0]).await?;
        Ok(JsSet(records.values::<Vec<String>>("userIds")?.into_iter().flatten().collect()))
    }

    pub async fn get_storage_cluster_codes(&self, user_ids: &[String]) -> Result<Vec<String>> {
        let mut sql = Sql::new("select distinct \"storageClusterCode\" from \"repositories\"");
        sql.filter_in("userId", user_ids);
        self.db.run(&sql).await?.values("storageClusterCode")
    }

    pub async fn get_latest_meter_readings(&self) -> Result<JsMap<String, JsDate>> {
        let sql = "select \"storageClusterCode\", max(\"timestamp\") as \"timestamp\" from \"repositoryMeter\" \
             group by \"storageClusterCode\"";
        let readings: Vec<MeterReading> = self.db.query(sql, &[]).await?.collect()?;
        Ok(JsMap(readings.into_iter().map(|reading| (reading.storage_cluster_code, reading.timestamp)).collect()))
    }

    pub async fn get_repository_readings(
        &self,
        user_ids: &[String],
        from: JsDate,
        until: JsDate,
        earliest_baseline_at: JsDate,
    ) -> Result<RepositoryReadings> {
        let mut opening = select_readings("distinct on (\"repositoryMeterHistory\".\"repositoryId\") ", user_ids);
        between(&mut opening, earliest_baseline_at, from);
        opening.push(
            " order by \"repositoryMeterHistory\".\"repositoryId\", \"repositoryMeterHistory\".\"timestamp\" desc",
        );
        let mut during = select_readings("", user_ids);
        between(&mut during, from, until);
        during.push(" order by \"repositoryMeterHistory\".\"timestamp\"");

        let (opening, during) = try_join!(self.db.run(&opening), self.db.run(&during))?;
        let mut opening = to_readings(opening)?;
        for reading in &mut opening {
            reading.timestamp = from;
        }
        Ok(RepositoryReadings { opening, during: to_readings(during)? })
    }

    pub async fn get_usage_records(
        &self,
        billing_subscription_id: &str,
        from_day: &str,
        until_day: &str,
    ) -> Result<Vec<UsageRecord>> {
        let sql = "select \"billingUsageRecords\".* from \"billingUsageRecords\" \
             where \"billingSubscriptionId\" = $1 and \"billingUsageRecords\".\"day\" >= $2 \
             and \"billingUsageRecords\".\"day\" < $3 order by \"billingUsageRecords\".\"day\"";
        let params = params![billing_subscription_id, start_of_utc_day(from_day)?, start_of_utc_day(until_day)?];
        let records = self.db.query(sql, &params).await?.rows.into_iter();
        records.map(|row| BillingUsageRecord::from_row(row).map(with_funding)).collect()
    }

    pub async fn get_unreported_usage(&self) -> Result<Vec<UnreportedUsage>> {
        const UNREPORTED: &str = "select \"billingUsageRecords\".*, \"billingCustomers\".\"providerCustomerId\", \
             \"billingSubscriptions\".\"currentPeriodStart\", \"billingSubscriptions\".\"currentPeriodEnd\", \
             \"billingSubscriptions\".\"cancelAt\", \"billingSubscriptions\".\"endedAt\" \
             from \"billingUsageRecords\" inner join \"billingSubscriptions\" \
             on \"billingSubscriptions\".\"id\" = \"billingUsageRecords\".\"billingSubscriptionId\" \
             inner join \"billingCustomers\" \
             on \"billingCustomers\".\"id\" = \"billingSubscriptions\".\"billingCustomerId\" \
             where \"billingUsageRecords\".\"reportedAt\" is null order by \"billingUsageRecords\".\"day\"";
        let rows = self.db.query(UNREPORTED, &[]).await?;
        rows.numbers(&["megabyteMonths"]).replace("day", parse_day)?.collect()
    }

    pub async fn mark_usage_reported(&self, ids: &[String], reported_at: JsDate) -> Result<()> {
        let mut sql = Sql::update("billingUsageRecords", |columns| {
            columns.set("reportedAt", reported_at);
            columns.set("lastReportError", SqlParam::Null);
        });
        sql.push(", \"reportAttempts\" = \"reportAttempts\" + ").bind(1).filter_in("id", ids);
        self.db.run(&sql).await.map(|_| ())
    }

    pub async fn mark_usage_report_failed(&self, id: &str, error: &str) -> Result<()> {
        let sql = "update \"billingUsageRecords\" set \"lastReportError\" = $1, \
             \"reportAttempts\" = \"reportAttempts\" + $2 where \"id\" = $3";
        self.db.query(sql, &params![error, 1, id]).await.map(|_| ())
    }
}
