use js_compat::cron::CronTime;
use js_compat::{JsDate, JsObject, JsValue, Zone, countries, utf16};

const NOW: JsDate = JsDate(1_767_225_600_000);
const REGION_GROUPINGS: [&str; 7] = ["EU", "EZ", "QO", "UN", "XA", "XB", "ZZ"];

fn text(value: &JsValue) -> &str {
    value.as_str().unwrap_or_default()
}

fn is_defined(value: &JsValue, key: &str) -> bool {
    value.get(key).is_some_and(|field| !field.is_undefined())
}

fn is_true(value: &JsValue, key: &str) -> bool {
    value.get(key).and_then(JsValue::as_bool) == Some(true)
}

/// A date, or a text that is not one: the checks of an object also see the values that zod refused.
fn date_given<'a>(value: &'a JsValue, key: &str) -> Option<&'a JsValue> {
    value.get(key).filter(|date| !date.is_nullish() && date.as_str() != Some(""))
}

fn to_number(date: &JsValue) -> f64 {
    match date {
        JsValue::Date(date) => date.millis() as f64,
        text_of_date => js_compat::to_number(text(text_of_date)),
    }
}

fn runs_next(cron: &str, zone: &Zone) -> bool {
    CronTime::parse(cron).and_then(|cron| cron.next_date_from(NOW, zone, NOW)).is_ok()
}

pub fn has_no_control_character(value: &JsValue) -> bool {
    !text(value).contains(char::is_control)
}

pub fn is_not_blank(value: &JsValue) -> bool {
    !js_compat::trim(text(value)).is_empty()
}

pub fn current_region_code(value: JsValue) -> JsValue {
    let code = text(&value);
    let region = countries::locale_region(code).ok().flatten();
    region.map_or_else(|| code.to_uppercase(), |region| region.into_owned()).into()
}

pub fn is_checkout_country(value: &JsValue) -> bool {
    let code = text(value);
    !REGION_GROUPINGS.contains(&code) && countries::region_name(code).is_ok_and(|name| name.is_some())
}

pub fn has_offer_target(offer: &JsValue) -> bool {
    let is_filled = |key| offer.get(key).and_then(JsValue::as_array).is_some_and(|items| !items.is_empty());
    is_filled("roleIds") || is_filled("discordUserIds")
}

pub fn keeps_minimum_with_subscription(grant: &JsValue) -> bool {
    !is_true(grant, "keepMinimum") || is_true(grant, "requiresSubscription")
}

pub fn has_one_reward(offer: &JsValue) -> bool {
    if is_true(offer, "isCredit") {
        !is_true(offer, "requiresSubscription") && !is_true(offer, "keepMinimum")
    } else {
        date_given(offer, "creditExpiresAt").is_none()
    }
}

pub fn outlasts_offer(offer: &JsValue) -> bool {
    match (date_given(offer, "endsAt"), date_given(offer, "creditExpiresAt")) {
        (Some(ends_at), Some(expires_at)) if is_true(offer, "isCredit") => match (ends_at, expires_at) {
            (JsValue::String(ends_at), JsValue::String(expires_at)) => utf16::compare(ends_at, expires_at).is_le(),
            _ => to_number(ends_at) <= to_number(expires_at),
        },
        _ => true,
    }
}

pub fn strip_at(value: JsValue) -> JsValue {
    let domain = text(&value);
    domain.strip_prefix('@').unwrap_or(domain).into()
}

pub fn has_outcome(value: &JsValue) -> bool {
    is_defined(value, "status") || is_defined(value, "success")
}

pub fn resolve_outcome(value: JsValue) -> JsValue {
    let status = value.get("status").filter(|status| !status.is_nullish()).cloned();
    let fallback = if is_true(&value, "success") { "complete" } else { "failed" };
    JsObject::new()
        .with("status", status.unwrap_or_else(|| fallback.into()))
        .with("durationMs", value.get("durationMs").cloned().unwrap_or(JsValue::Undefined))
        .into()
}

pub fn is_valid_schedule(schedule: &JsValue) -> bool {
    let field = |key| schedule.get(key).map(text).unwrap_or_default();
    Zone::parse_iana(field("timezone")).is_some_and(|zone| runs_next(field("cron"), &zone))
}

pub fn names_ticket_target(ticket: &JsValue) -> bool {
    let (wanted, unwanted) = match ticket.get("action").and_then(JsValue::as_str) {
        Some("connection.delete") => ("connectionId", "repositoryId"),
        _ => ("repositoryId", "connectionId"),
    };
    is_defined(ticket, wanted) && !is_defined(ticket, unwanted)
}

pub fn is_cron_expression(value: &JsValue) -> bool {
    CronTime::parse(text(value)).is_ok()
}
