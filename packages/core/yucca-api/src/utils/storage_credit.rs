use backups_shared::constants::MS_PER_DAY;
use component::{Error, Model, Result, js_function};
use js_compat::{Civil, JsDate, number_to_string, numbers};

use crate::constants::MB;
use crate::utils::js;

pub const CREDIT_MINIMUM: f64 = 500_000.0;

#[derive(Clone, Copy, Debug, Model, PartialEq)]
pub struct CreditPeriod {
    pub period_start: JsDate,
    pub period_end: JsDate,
    pub anchor_day: f64,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct CreditCoverage {
    pub byte_days: String,
    pub required: f64,
    pub funded: f64,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct CreditState {
    #[model(flatten)]
    pub period: CreditPeriod,
    pub byte_days: String,
    pub funded: f64,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct CreditCharge {
    pub debit: f64,
    #[model(flatten)]
    pub coverage: CreditCoverage,
}

fn byte_days(text: &str) -> Result<i128> {
    text.parse().map_err(|_| Error::new("SyntaxError", format!("Cannot convert {text} to a BigInt")))
}

fn whole(number: f64) -> Result<i128> {
    if number.is_finite() && number.fract() == 0.0 {
        return Ok(number as i128);
    }
    let number = number_to_string(number);
    let message = format!("The number {number} cannot be converted to a BigInt because it is not an integer");
    Err(Error::new("RangeError", message))
}

fn byte_days_per_megabyte_month(period: &CreditPeriod) -> Result<i128> {
    whole(period_days(period) * MB)
}

fn debit_for(required: f64, funded: f64, available: f64) -> f64 {
    js::min(available, js::max(0.0, required - funded))
}

#[js_function]
pub fn new_credit_period(day: JsDate, #[js(optional)] anchor_day: Option<f64>) -> CreditPeriod {
    let start = day.utc_fields();
    let anchor_day = anchor_day.unwrap_or(start.day as f64);
    let last_day = Civil::date(start.year, start.month + 2, 0).to_utc().utc_fields().day;
    let end_day = js::min(anchor_day, last_day as f64) as i64;
    let period_end = Civil::date(start.year, start.month + 1, end_day).to_utc();
    CreditPeriod { period_start: day, period_end, anchor_day }
}

#[js_function]
pub fn period_days(period: &CreditPeriod) -> f64 {
    let length = period.period_end.millis() - period.period_start.millis();
    js::max(1.0, numbers::round(length as f64 / MS_PER_DAY as f64))
}

#[js_function]
pub fn measure_credit_usage(
    period: &CreditPeriod,
    #[js(optional)] previous: Option<&CreditCoverage>,
    excess_bytes: f64,
    available: f64,
) -> Result<CreditCharge> {
    let divisor = byte_days_per_megabyte_month(period)?;
    let funded = previous.map_or(0.0, |previous| previous.funded);
    let start = previous.map_or(Ok(0), |previous| byte_days(&previous.byte_days))?;
    let total = start + whole(excess_bytes)?;
    let usage = ((total + divisor / 2) / divisor) as f64;
    let minimum = if excess_bytes > 0.0 { CREDIT_MINIMUM } else { 0.0 };
    let required = js::max(js::max(usage, previous.map_or(0.0, |previous| previous.required)), minimum);
    let can_start = funded > 0.0 || available >= CREDIT_MINIMUM;
    let debit = if can_start { debit_for(required, funded, available) } else { 0.0 };
    let covered = funded + debit;
    let coverage = if covered < required {
        CreditCoverage { byte_days: (whole(covered)? * divisor).to_string(), required: covered, funded: covered }
    } else {
        CreditCoverage { byte_days: total.to_string(), required, funded: covered }
    };
    Ok(CreditCharge { debit, coverage })
}

#[js_function]
pub fn fund_subscription(required: f64, funded: f64, available: f64) -> CreditCharge {
    let debit = debit_for(required, funded, available);
    let coverage = CreditCoverage { byte_days: "0".to_owned(), required, funded: funded + debit };
    CreditCharge { debit, coverage }
}

#[js_function]
pub fn remaining_coverage(state: &CreditState) -> Result<f64> {
    let used = byte_days(&state.byte_days)? / byte_days_per_megabyte_month(&state.period)?;
    Ok(js::max(0.0, state.funded - used as f64))
}
