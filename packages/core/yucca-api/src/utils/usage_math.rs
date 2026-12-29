use backups_shared::constants::{MS_PER_DAY, SECONDS_PER_DAY};
use component::{Model, Result, js_function};
use js_compat::{JsDate, JsValue, Zone, number_to_string, numbers, parse_date, to_number};

use crate::constants::{MB, MB_PER_TB, SECONDS_PER_MONTH, STRIPE_DECIMAL_PLACES};
use crate::schema::tables::billing_usage_record::BillingUsageRecord;
use crate::types::billing::UsageRecord;
use crate::utils::js;

#[derive(Clone, Copy, Debug, Model, PartialEq)]
pub struct DayUsage {
    pub megabyte_months: f64,
    #[model(optional)]
    pub entitled: Option<bool>,
    #[model(optional)]
    pub funded: Option<f64>,
}

impl From<&UsageRecord> for DayUsage {
    fn from(record: &UsageRecord) -> Self {
        Self { megabyte_months: record.megabyte_months, entitled: Some(record.entitled), funded: record.funded }
    }
}

#[js_function]
pub fn to_terabyte_months(megabyte_months: f64) -> String {
    numbers::to_fixed(megabyte_months / MB_PER_TB, STRIPE_DECIMAL_PLACES)
}

/// `String(-0)` is `"0"`, hence the added zero.
#[js_function]
pub fn to_megabyte_months(terabyte_months: &JsValue) -> f64 {
    let terabyte_months = match terabyte_months {
        JsValue::Number(value) => *value + 0.0,
        JsValue::String(text) => to_number(text),
        _ => f64::NAN,
    };
    numbers::round(terabyte_months * MB_PER_TB)
}

#[js_function]
pub fn price_per_megabyte_month(price_per_terabyte_month: f64) -> String {
    number_to_string(price_per_terabyte_month / MB_PER_TB)
}

#[js_function]
pub fn day_megabyte_months(billable_bytes: f64) -> f64 {
    numbers::round((billable_bytes * SECONDS_PER_DAY as f64) / (MB * SECONDS_PER_MONTH))
}

#[js_function]
pub fn amount_for_megabyte_months(megabyte_months: f64, unit_amount_decimal: &str) -> f64 {
    numbers::round(megabyte_months * to_number(unit_amount_decimal))
}

#[js_function]
pub fn to_utc_day(at: JsDate) -> String {
    at.to_utc_day()
}

#[js_function]
pub fn to_usage_record(record: BillingUsageRecord) -> UsageRecord {
    UsageRecord {
        id: record.id,
        billing_subscription_id: record.billing_subscription_id,
        day: to_utc_day(record.day),
        user_ids: record.user_ids,
        billable_bytes: record.billable_bytes,
        megabyte_months: js::to_number(&record.megabyte_months),
        unit_amount_decimal: record.unit_amount_decimal,
        currency: record.currency,
        reported_at: record.reported_at,
        report_attempts: record.report_attempts,
        last_report_error: record.last_report_error,
        created_at: record.created_at,
        entitled: record.entitled,
        credit_funded: record.credit_funded,
        funded: None,
        rest: record.rest,
    }
}

#[js_function]
pub fn format_utc_day(at: JsDate) -> String {
    at.format_long()
}

#[js_function]
pub fn start_of_utc_day(day: &str) -> Result<JsDate> {
    parse_date(&format!("{day}T00:00:00.000Z"), &Zone::utc()).ok_or_else(js::invalid_date)
}

#[js_function]
pub fn add_utc_days(day: &str, days: f64) -> Result<String> {
    let shifted = start_of_utc_day(day)?.millis() as f64 + days * MS_PER_DAY as f64;
    js::date(shifted).map(to_utc_day)
}

#[js_function]
pub fn first_usage_day_from(at: JsDate) -> Result<String> {
    let noon_aligned = js::date((at.millis() - MS_PER_DAY / 2) as f64)?;
    let day = to_utc_day(noon_aligned);
    if start_of_utc_day(&day)? == noon_aligned { Ok(day) } else { add_utc_days(&day, 1.0) }
}

#[js_function]
pub fn utc_days_between(from: &str, until: &str) -> Result<Vec<String>> {
    let mut days = Vec::new();
    let mut day = from.to_owned();
    while day.as_str() < until {
        let next = add_utc_days(&day, 1.0)?;
        days.push(std::mem::replace(&mut day, next));
    }
    Ok(days)
}

#[js_function]
pub fn sum_megabyte_months(records: &[DayUsage]) -> f64 {
    records.iter().fold(0.0, |sum, record| sum + record.megabyte_months)
}

fn is_minimum_waived(records: &[DayUsage]) -> bool {
    records.iter().all(|record| record.entitled == Some(true))
}

fn funded_megabyte_months(records: &[DayUsage]) -> f64 {
    records.last().and_then(|record| record.funded).unwrap_or(0.0)
}

#[js_function]
pub fn billed_megabyte_months(records: &[DayUsage], minimum: f64) -> f64 {
    if records.is_empty() {
        return 0.0;
    }
    let usage = sum_megabyte_months(records);
    let gross = if is_minimum_waived(records) { usage } else { js::max(usage, minimum) };
    js::max(0.0, gross - funded_megabyte_months(records))
}

/// Stripe's per-unit price bills a quantity, so a fixed charge for the minimum usage becomes the usage that costs it
/// at the price.
#[js_function]
pub fn charged_megabyte_months(
    records: &[DayUsage],
    minimum: f64,
    minimum_charge: Option<f64>,
    unit_amount_decimal: Option<&str>,
) -> f64 {
    let billed = billed_megabyte_months(records, minimum);
    let unit_amount = unit_amount_decimal.map_or(f64::NAN, to_number);
    let Some(charge) = minimum_charge.filter(|_| unit_amount > 0.0) else {
        return billed;
    };
    let unpaid_base = js::max(0.0, minimum - funded_megabyte_months(records));
    if billed == 0.0 || is_minimum_waived(records) || unpaid_base == 0.0 || unpaid_base.is_nan() {
        return billed;
    }
    billed - unpaid_base + numbers::round((charge * unpaid_base) / (minimum * unit_amount))
}
