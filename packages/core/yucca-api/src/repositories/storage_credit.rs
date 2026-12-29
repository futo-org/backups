use backups_shared::constants::MS_PER_DAY;
use component::{Callback, Ctx, Error, JsMap, Model, Result, Row, component, js_function};
use db::{Db, Row, Sql, SqlParam, params};
use js_compat::{JsDate, JsValue, numbers};

use crate::constants::MB;
use crate::dto::billing::{StorageBalance, StorageBalanceLot};
use crate::env::Env;
use crate::repositories::billing_usage::NewUsageRecord;
use crate::schema::tables::storage_credit::{StorageCredit, StorageCreditDay, StorageCreditSource};
use crate::utils::js;
use crate::utils::storage_credit::{
    CREDIT_MINIMUM, CreditCharge, CreditCoverage, CreditPeriod, CreditState, fund_subscription, measure_credit_usage,
    new_credit_period, period_days, remaining_coverage,
};
use crate::utils::usage_math::{DayUsage, billed_megabyte_months, start_of_utc_day, to_utc_day};

#[derive(Clone, Debug, Model)]
pub struct NewStorageCredit {
    pub user_id: String,
    pub source: StorageCreditSource,
    pub reference: String,
    pub megabyte_months: f64,
    pub reason: String,
    pub created_by: String,
    pub created_at: JsDate,
    pub ends_at: Option<JsDate>,
}

#[derive(Clone, Debug, Model)]
pub struct IssuedCredit {
    pub credit: StorageCredit,
    pub created: bool,
}

#[derive(Clone, Debug, Model, Row)]
pub struct RevokedCredit {
    pub id: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct CreditPayer {
    pub first: JsDate,
    pub latest: Option<JsDate>,
}

#[derive(Clone, Debug, Model)]
pub struct CreditMeter {
    pub user_id: String,
    pub day: JsDate,
    pub user_ids: Vec<String>,
    pub excess_bytes: f64,
}

#[derive(Clone, Debug, Model)]
pub struct SubscriptionMeter {
    pub period: CreditPeriod,
    pub record: NewUsageRecord<JsDate>,
}

#[derive(Row)]
struct PayerRow {
    user_id: String,
    first: JsDate,
    latest: Option<JsDate>,
}

#[derive(Row)]
struct MeteredLot {
    id: String,
    source: StorageCreditSource,
    megabyte_months: JsValue,
    created_at: JsDate,
    ends_at: Option<JsDate>,
    revoked_at: Option<JsDate>,
    spent: JsValue,
    day: Option<JsDate>,
    usage_record_id: Option<String>,
    period_start: Option<JsDate>,
    period_end: Option<JsDate>,
    anchor_day: Option<f64>,
    funded: JsValue,
    byte_days: Option<String>,
}

#[derive(Row)]
struct UsableLot {
    id: String,
    megabyte_months: JsValue,
    spent: JsValue,
}

#[derive(Row)]
struct RecordedDay {
    megabyte_months: JsValue,
    entitled: bool,
}

struct ActiveMeter {
    day: JsDate,
    state: CreditState,
}

struct SubscriberUsage {
    record_id: String,
    gross: f64,
}

impl MeteredLot {
    fn describe(&self, now: JsDate) -> StorageBalanceLot {
        let (amount, spent) = (js::to_number(&self.megabyte_months), js::number_or_zero(&self.spent));
        let is_usable =
            self.created_at <= now && self.revoked_at.is_none() && self.ends_at.is_none_or(|ends_at| ends_at > now);
        StorageBalanceLot {
            id: self.id.clone(),
            source: self.source,
            created_at: self.created_at,
            ends_at: self.ends_at,
            revoked_at: self.revoked_at,
            amount,
            spent,
            available: if is_usable { amount - spent } else { 0.0 },
        }
    }

    fn active_meter(&self, now: JsDate) -> Option<ActiveMeter> {
        let funded = js::to_number(&self.funded);
        let period_end = self.period_end.filter(|period_end| *period_end > now)?;
        if self.usage_record_id.is_some() || funded <= 0.0 {
            return None;
        }
        let period = CreditPeriod { period_start: self.period_start?, period_end, anchor_day: self.anchor_day? };
        Some(ActiveMeter { day: self.day?, state: CreditState { period, byte_days: self.byte_days.clone()?, funded } })
    }
}

impl UsableLot {
    fn available(&self) -> f64 {
        js::to_number(&self.megabyte_months) - js::number_or_zero(&self.spent)
    }
}

impl StorageCreditDay {
    fn period(&self) -> CreditPeriod {
        CreditPeriod { period_start: self.period_start, period_end: self.period_end, anchor_day: self.anchor_day }
    }

    fn coverage(&self) -> CreditCoverage {
        CreditCoverage {
            byte_days: self.byte_days.clone(),
            required: js::to_number(&self.required),
            funded: js::to_number(&self.funded),
        }
    }

    fn remaining_coverage(&self) -> Result<f64> {
        let CreditCoverage { byte_days, funded, .. } = self.coverage();
        remaining_coverage(&CreditState { period: self.period(), byte_days, funded })
    }
}

fn is_same_credit(existing: &StorageCredit, credit: &NewStorageCredit) -> bool {
    existing.user_id == credit.user_id
        && js::to_number(&existing.megabyte_months) == credit.megabyte_months
        && existing.ends_at == credit.ends_at
        && existing.reason == credit.reason
        && existing.created_by == credit.created_by
}

#[js_function]
pub async fn issue_credit(db: &Db, credit: NewStorageCredit) -> Result<IssuedCredit> {
    let mut authorship = [
        ("reason", SqlParam::from(&credit.reason)),
        ("createdBy", SqlParam::from(&credit.created_by)),
        ("createdAt", SqlParam::from(credit.created_at)),
    ];
    if credit.source == StorageCreditSource::Offer {
        authorship.reverse();
    }
    let source = credit.source.as_str();
    let mut sql = Sql::insert_into("storageCredits", |columns| {
        columns.set("userId", &credit.user_id);
        columns.set("source", source);
        columns.set("reference", &credit.reference);
        columns.set("megabyteMonths", credit.megabyte_months);
        for (column, value) in authorship {
            columns.set(column, value);
        }
        columns.set("endsAt", credit.ends_at);
    });
    sql.push(" on conflict (\"source\", \"reference\") do nothing returning *");
    if let Some(credit) = db.run(&sql).await?.take_first()? {
        return Ok(IssuedCredit { credit, created: true });
    }
    let sql = "select * from \"storageCredits\" where \"source\" = $1 and \"reference\" = $2";
    let existing: StorageCredit = db.query(sql, &params![source, &credit.reference]).await?.take_first_or_throw()?;
    if !is_same_credit(&existing, &credit) {
        return Err(Error::conflict("This request already issued different credits. Reload the balance."));
    }
    Ok(IssuedCredit { credit: existing, created: false })
}

async fn latest_day_before(db: &Db, user_id: &str, until: JsDate) -> Result<Option<StorageCreditDay>> {
    let sql =
        "select * from \"storageCreditDays\" where \"userId\" = $1 and \"day\" < $2 order by \"day\" desc limit $3";
    db.query(sql, &params![user_id, until, 1]).await?.take_first()
}

async fn lock_usable_lots(db: &Db, user_id: &str, day: JsDate) -> Result<Vec<UsableLot>> {
    const LOTS: &str = "select \"lot\".*, (select sum(\"spend\".\"megabyteMonths\") as \"spent\" \
         from \"storageCreditDebits\" as \"spend\" where \"spend\".\"creditId\" = \"lot\".\"id\") as \"spent\" \
         from \"storageCredits\" as \"lot\" where \"lot\".\"userId\" = $1 and \"lot\".\"createdAt\" < $2 \
         and (\"lot\".\"revokedAt\" is null or \"lot\".\"revokedAt\" > $3) \
         and (\"lot\".\"endsAt\" is null or \"lot\".\"endsAt\" > $4) \
         order by \"lot\".\"endsAt\" asc nulls last, (lot.source = 'purchase'), \"lot\".\"createdAt\", \"lot\".\"id\" \
         for update";
    db.query(LOTS, &params![user_id, day.plus_days(1), day, day]).await?.collect()
}

async fn spend(db: &Db, lots: &[UsableLot], day_id: &str, debit: f64) -> Result<()> {
    let sql = "insert into \"storageCreditDebits\" (\"creditId\", \"dayId\", \"megabyteMonths\") values ($1, $2, $3)";
    let mut remaining = debit;
    for lot in lots {
        if remaining == 0.0 {
            break;
        }
        let amount = js::min(remaining, lot.available());
        if amount > 0.0 {
            db.query(sql, &params![&lot.id, day_id, amount]).await?;
            remaining -= amount;
        }
    }
    Ok(())
}

#[component]
pub struct StorageCreditRepository {
    ctx: Ctx,
    db: Db,
}

#[component]
impl StorageCreditRepository {
    pub fn new(ctx: Ctx, db: Db) -> Self {
        Self { ctx, db }
    }

    pub async fn issue(&self, credit: NewStorageCredit) -> Result<IssuedCredit> {
        issue_credit(&self.db, credit).await
    }

    pub async fn revoke(&self, user_id: &str, id: &str, staff: &str) -> Result<Option<RevokedCredit>> {
        let sql = "update \"storageCredits\" set \"revokedAt\" = $1, \"revokedBy\" = $2 where \"userId\" = $3 \
             and \"id\" = $4 and \"revokedAt\" is null and \"source\" != $5 returning \"id\"";
        let purchase = StorageCreditSource::Purchase.as_str();
        let revoked = self.db.query(sql, &params![self.ctx.now(), staff, user_id, id, purchase]).await?;
        revoked.take_first()
    }

    /// One statement prevents a concurrent debit from showing up as both available balance and reserve.
    pub async fn balances(
        &self,
        user_id: &str,
        now: JsDate,
        #[js(optional)] current_bytes: Option<Callback<(), f64>>,
    ) -> Result<Option<StorageBalance>> {
        const LOTS: &str = "select \"lot\".*, (select sum(\"spend\".\"megabyteMonths\") as \"spent\" \
             from \"storageCreditDebits\" as \"spend\" where \"spend\".\"creditId\" = \"lot\".\"id\") as \"spent\", \
             \"meter\".\"day\", \"meter\".\"usageRecordId\", \"meter\".\"periodStart\", \"meter\".\"periodEnd\", \
             \"meter\".\"anchorDay\", \"meter\".\"funded\", \"meter\".\"byteDays\", \"meter\".\"required\" \
             from \"storageCredits\" as \"lot\" left join (select * from \"storageCreditDays\" \
             where \"userId\" = $1 and \"day\" < $2 order by \"day\" desc limit $3) as \"meter\" on true \
             where \"lot\".\"userId\" = $4 order by \"lot\".\"endsAt\" asc nulls last, (lot.source = 'purchase'), \
             \"lot\".\"createdAt\", \"lot\".\"id\"";
        let today = start_of_utc_day(&to_utc_day(now))?;
        let params = params![user_id, today.plus_days(1), 1, user_id];
        let lots: Vec<MeteredLot> = self.db.query(LOTS, &params).await?.collect()?;
        let Some(first) = lots.first() else {
            return Ok(None);
        };
        let history: Vec<StorageBalanceLot> = lots.iter().map(|lot| lot.describe(now)).collect();
        let available = history.iter().fold(0.0, |total, lot| total + lot.available);
        let active = first.active_meter(now);
        let covered = active.as_ref().map_or(Ok(0.0), |active| remaining_coverage(&active.state))?;
        let has_credits = match active {
            Some(_) => covered + available > 0.0,
            None => available >= CREDIT_MINIMUM,
        };
        let access = match current_bytes.filter(|_| has_credits) {
            Some(current_bytes) => pending_usage(active.as_ref(), today, &current_bytes).await? <= covered + available,
            None => has_credits,
        };
        let period_end = active.map(|active| active.state.period.period_end);
        Ok(Some(StorageBalance { available, covered, period_end, minimum: CREDIT_MINIMUM, access, history }))
    }

    pub async fn payers(&self) -> Result<JsMap<String, CreditPayer>> {
        let sql = "select \"c\".\"userId\", min(\"c\".\"createdAt\") as \"first\", \
             (select max(\"d\".\"day\") as \"latest\" from \"storageCreditDays\" as \"d\" \
             where \"d\".\"userId\" = \"c\".\"userId\") as \"latest\" \
             from \"storageCredits\" as \"c\" group by \"c\".\"userId\"";
        let rows: Vec<PayerRow> = self.db.query(sql, &[]).await?.collect()?;
        let payers =
            rows.into_iter().map(|PayerRow { user_id, first, latest }| (user_id, CreditPayer { first, latest }));
        Ok(JsMap(payers.collect()))
    }

    pub async fn record(
        &self,
        meter: CreditMeter,
        #[js(optional)] subscription: Option<SubscriptionMeter>,
    ) -> Result<()> {
        self.db.transaction(|db| self.record_within(db, meter, subscription)).await
    }

    async fn record_within(&self, db: Db, meter: CreditMeter, subscription: Option<SubscriptionMeter>) -> Result<()> {
        let CreditMeter { user_id, day, user_ids, excess_bytes } = meter;
        let sql = "select \"id\" from \"users\" where \"id\" = $1 for update";
        db.query(sql, &[(&user_id).into()]).await?.first_or_throw()?;
        let sql = "select \"id\" from \"storageCreditDays\" where \"userId\" = $1 and \"day\" = $2";
        if db.query(sql, &params![&user_id, day]).await?.first().is_some() {
            return Ok(());
        }
        let previous = latest_day_before(&db, &user_id, day).await?;
        let continuing = previous.as_ref().filter(|previous| previous.period_end > day);
        let prepaid = continuing.filter(|previous| previous.usage_record_id.is_none());
        let is_subscribed = subscription.is_some();
        let period = match (&subscription, prepaid) {
            (Some(subscription), _) => subscription.period,
            (None, Some(previous)) => previous.period(),
            (None, None) => {
                let ended = previous.as_ref().filter(|previous| previous.period_end == day);
                let funded = ended.filter(|previous| js::to_number(&previous.funded) > 0.0);
                new_credit_period(day, funded.map(|previous| previous.anchor_day))
            }
        };
        let prior = continuing
            .filter(|previous| previous.usage_record_id.is_some() == is_subscribed)
            .filter(|previous| previous.period_start == period.period_start)
            .map(StorageCreditDay::coverage);
        let usage = match subscription {
            Some(subscription) => {
                let Some(usage) = self.record_usage(&db, subscription, day).await? else {
                    return Ok(());
                };
                Some(usage)
            }
            None => None,
        };
        let lots = lock_usable_lots(&db, &user_id, day).await?;
        let available = lots.iter().fold(0.0, |sum, lot| sum + lot.available());
        let CreditCharge { debit, coverage } = match &usage {
            Some(usage) => {
                let transferred = prepaid.map_or(Ok(0.0), StorageCreditDay::remaining_coverage)?;
                let funded = prior.map_or(transferred, |prior| prior.funded);
                fund_subscription(usage.gross, funded, available)
            }
            None => measure_credit_usage(&period, prior.as_ref(), excess_bytes, available)?,
        };
        if let Some(usage) = usage.as_ref().filter(|_| coverage.funded != 0.0) {
            keep_funding(&db, &usage.record_id, coverage.funded).await?;
        }
        let is_unfunded = !is_subscribed && coverage.funded == 0.0;
        let sql = "insert into \"storageCreditDays\" (\"userId\", \"day\", \"userIds\", \"usageRecordId\", \
             \"periodStart\", \"periodEnd\", \"anchorDay\", \"byteDays\", \"required\", \"funded\") \
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning \"id\"";
        let params = params![
            user_id,
            day,
            SqlParam::array(user_ids),
            usage.map(|usage| usage.record_id),
            period.period_start,
            if is_unfunded { day.plus_days(1) } else { period.period_end },
            period.anchor_day,
            coverage.byte_days,
            coverage.required,
            coverage.funded,
        ];
        let recorded = db.query(sql, &params).await?.first_or_throw()?;
        spend(&db, &lots, &id_of(recorded)?, debit).await
    }

    /// Subscriber credits buy exactly the quantities that would have gone to the provider. This includes days before
    /// the first top-up, and keeps the plan's daily rounding and minimum.
    async fn record_usage(
        &self,
        db: &Db,
        subscription: SubscriptionMeter,
        day: JsDate,
    ) -> Result<Option<SubscriberUsage>> {
        let SubscriptionMeter { period, record } = subscription;
        let (subscription_id, recorded_day) = (record.billing_subscription_id.clone(), record.day);
        let mut sql = record.insert_on(recorded_day);
        sql.push(" returning \"id\"");
        let Some(created) = db.run(&sql).await?.first() else {
            return Ok(None);
        };
        let sql = "select \"megabyteMonths\", \"entitled\" from \"billingUsageRecords\" \
             where \"billingSubscriptionId\" = $1 and \"day\" >= $2 and \"day\" <= $3";
        let records: Vec<RecordedDay> =
            db.query(sql, &params![subscription_id, period.period_start, day]).await?.collect()?;
        let records: Vec<DayUsage> = records
            .iter()
            .map(|record| DayUsage {
                megabyte_months: js::to_number(&record.megabyte_months),
                entitled: Some(record.entitled),
                funded: None,
            })
            .collect();
        let minimum = Env::new(&self.ctx).billing_minimum_megabyte_months();
        Ok(Some(SubscriberUsage { record_id: id_of(created)?, gross: billed_megabyte_months(&records, minimum) }))
    }
}

/// Reserves enough for the current rate since the last complete reading. Only the worker posts debits.
async fn pending_usage(active: Option<&ActiveMeter>, today: JsDate, current_bytes: &Callback<(), f64>) -> Result<f64> {
    let (period, pending_days) = match active {
        Some(ActiveMeter { day, state }) => {
            let elapsed = (today.millis() - day.millis()) as f64 / MS_PER_DAY as f64;
            (state.period, js::max(0.0, elapsed))
        }
        None => (new_credit_period(today, None), 1.0),
    };
    let bytes = current_bytes.call(()).await?;
    Ok(numbers::round(((bytes / MB) * pending_days) / period_days(&period)))
}

/// Keeps the invoice calculation with the usage record even after account deletion removes the wallet.
async fn keep_funding(db: &Db, usage_record_id: &str, funded: f64) -> Result<()> {
    let sql = "update \"billingUsageRecords\" set \"creditFunded\" = $1 where \"id\" = $2";
    db.query(sql, &params![funded, usage_record_id]).await.map(|_| ())
}

fn id_of(mut row: Row) -> Result<String> {
    component::FromJs::from_js(row.take("id").unwrap_or_default())
}
