use component::{Model, Result, js_function};
use js_compat::{JsDate, intl, numbers, utf16};

use crate::schema::tables::email_suppression::EmailSuppressionReason;
use crate::utils::js::from_js_error;

const BYTE_UNITS: [&str; 6] = ["B", "KB", "MB", "GB", "TB", "PB"];

#[derive(Clone, Debug, Model)]
pub struct EmailCard {
    pub brand: String,
    pub last4: String,
}

pub fn is_undeliverable(suppressed: &[EmailSuppressionReason]) -> bool {
    use EmailSuppressionReason::{Bounced, Complained};
    suppressed.iter().any(|reason| matches!(reason, Bounced | Complained))
}

#[js_function]
pub fn format_email_timestamp(date: JsDate) -> String {
    date.format_short_utc()
}

#[js_function]
pub fn format_email_bytes(bytes: f64) -> String {
    let largest = BYTE_UNITS.len() - 1;
    let exponent = if bytes > 0.0 { (numbers::log10(bytes) / 3.0).floor().min(largest as f64) } else { 0.0 };
    let fraction_digits = if exponent == 0.0 { 0 } else { 2 };
    let unit = if exponent < 0.0 { "undefined" } else { BYTE_UNITS[exponent as usize] };
    format!("{} {unit}", intl::format_decimal(bytes / 1000_f64.powi(exponent as i32), fraction_digits))
}

#[js_function]
pub fn format_email_money(minor_units: f64, currency: &str) -> Result<String> {
    let currency = utf16::to_upper_case(currency);
    let digits = intl::currency_digits(&currency).map_err(from_js_error)?;
    intl::format_currency(minor_units / 10_f64.powi(digits as i32), &currency).map_err(from_js_error)
}

fn card_brand(brand: &str) -> Option<&'static str> {
    Some(match brand {
        "amex" => "American Express",
        "cartes_bancaires" => "Cartes Bancaires",
        "diners" => "Diners Club",
        "discover" => "Discover",
        "eftpos_au" => "eftpos",
        "jcb" => "JCB",
        "mastercard" => "Mastercard",
        "unionpay" => "UnionPay",
        "visa" => "Visa",
        _ => return None,
    })
}

fn capitalize(text: &str) -> String {
    match text.chars().next() {
        Some(first) if first.len_utf16() == 1 => {
            let (first, rest) = text.split_at(first.len_utf8());
            utf16::to_upper_case(first) + rest
        }
        _ => text.to_owned(),
    }
}

#[js_function]
pub fn format_email_card(card: &EmailCard) -> String {
    let brand = card_brand(&card.brand).map_or_else(|| capitalize(&card.brand), str::to_owned);
    format!("{brand} ending in {}", card.last4)
}
