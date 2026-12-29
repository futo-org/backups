use std::time::Duration;

use component::{AbortSignal, Error, HttpResponse, Result};
use js_compat::numbers::number_to_string;
use js_compat::urls::UrlSearchParams;
use js_compat::{JsValue, Zone, parse_date, trim};

use super::errors::{RESPONSE_BODY_ERROR, processing, response_cause, reworded};
use super::{DeviceAuthorization, OpenidClient, Tokens};
use crate::utils::js::{Answer, header};

pub const DEVICE_CODE: &str = "urn:ietf:params:oauth:grant-type:device_code";
const DEFAULT_INTERVAL_SECONDS: f64 = 5.0;
const LONGEST_SLEEP_SECONDS: f64 = 5.0;

impl OpenidClient {
    pub async fn poll_device_authorization(&self, authorization: &DeviceAuthorization) -> Result<Tokens> {
        let mut interval = authorization.interval.unwrap_or(DEFAULT_INTERVAL_SECONDS);
        let expiry = self.ctx.clock.timeout_signal(lifetime(authorization.expires_in)?);
        loop {
            self.wait(interval, &expiry).await.map_err(reworded)?;
            let answer = self.request_device_tokens(&authorization.device_code, &expiry).await.map_err(reworded)?;
            let response = answer.head.clone();
            if response.status == 503 && header(&response, "retry-after").is_some() {
                let delay = self.retry_after(&response).ok_or_else(|| {
                    processing("invalid Retry-After header value", None).with_cause(response_cause(&response))
                })?;
                self.wait_longer(delay, interval, &expiry).await?;
                continue;
            }
            let error = match self.read_tokens(answer, false).await {
                Ok(tokens) => return Ok(tokens),
                Err(error) => error,
            };
            match pending_reason(&error) {
                Some("slow_down") => interval += 5.0,
                Some("authorization_pending") => {}
                _ => return Err(reworded(error)),
            }
            if let Some(delay) = self.retry_after(&response) {
                self.wait_longer(delay, interval, &expiry).await?;
            }
        }
    }

    async fn request_device_tokens(&self, device_code: &str, expiry: &AbortSignal) -> Result<Answer> {
        let form = UrlSearchParams::from_iter([("device_code", device_code)]);
        let signal = AbortSignal::any([expiry, &self.timeout()]);
        self.request_tokens_until(DEVICE_CODE, form, signal).await
    }

    /// The server may ask for a longer pause than the one before the next request.
    async fn wait_longer(&self, delay: f64, interval: f64, signal: &AbortSignal) -> Result<()> {
        if delay > interval { self.wait(delay - interval, signal).await } else { Ok(()) }
    }

    async fn wait(&self, duration: f64, signal: &AbortSignal) -> Result<()> {
        let mut remaining = duration;
        loop {
            signal.throw_if_aborted()?;
            if remaining <= 0.0 {
                return Ok(());
            }
            let sleep = remaining.min(LONGEST_SLEEP_SECONDS);
            self.ctx.clock.sleep(seconds(sleep)).await;
            remaining -= sleep;
        }
    }

    fn retry_after(&self, response: &HttpResponse) -> Option<f64> {
        let value = header(response, "retry-after")?;
        let value = trim(&value);
        if !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()) {
            return value.parse().ok();
        }
        let zone = Zone::parse(&self.ctx.os.time_zone()).unwrap_or_else(Zone::utc);
        let delay = parse_date(value, &zone)?.millis() - self.ctx.now().millis();
        (delay > 0).then(|| (delay as f64 / 1000.0).ceil())
    }
}

fn pending_reason(error: &Error) -> Option<&str> {
    let reason = error.is(RESPONSE_BODY_ERROR).then(|| error.fields().get("error"))?;
    reason.and_then(JsValue::as_str)
}

/// The delays `AbortSignal.timeout` accepts.
fn lifetime(seconds: f64) -> Result<Duration> {
    const LONGEST: f64 = u32::MAX as f64;
    let delay = seconds * 1000.0;
    let is_integer = delay.fract() == 0.0;
    if is_integer && delay <= LONGEST {
        return Ok(Duration::from_millis(delay as u64));
    }
    let received = number_to_string(delay);
    let complaint = if !is_integer {
        format!("an integer. Received {received}")
    } else if delay == LONGEST + 1.0 {
        format!(">= 0 && <= {LONGEST}. Received {received}")
    } else {
        format!(">= 0 && <= {LONGEST}. Received {}", grouped(&received))
    };
    let message = format!("The value of \"delay\" is out of range. It must be {complaint}");
    let code = "ERR_OUT_OF_RANGE";
    Err(Error::new("RangeError", message).with_code(code).with_field("code", code))
}

fn grouped(digits: &str) -> String {
    let mut text = String::with_capacity(digits.len() * 4 / 3);
    for (index, digit) in digits.char_indices() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            text.push('_');
        }
        text.push(digit);
    }
    text
}

fn seconds(seconds: f64) -> Duration {
    Duration::try_from_secs_f64(seconds).unwrap_or(Duration::MAX)
}
