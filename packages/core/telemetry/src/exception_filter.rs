use component::{Ctx, Error, Level};
use js_compat::{JsDate, JsValue};

use crate::errors::{error_name, error_status, error_summary, is_client_error};
use crate::interceptor::record_request;
use crate::{WideContextRepository, WideRequest};

pub struct LoggingExceptionFilter {
    ctx: Ctx,
    wide_context: WideContextRepository,
    start_time: JsDate,
}

impl LoggingExceptionFilter {
    pub fn new(ctx: Ctx, wide_context: WideContextRepository) -> Self {
        let start_time = ctx.clock.now();
        Self { ctx, wide_context, start_time }
    }

    pub fn log_rejection(&self, error: &Error, request: &WideRequest<'_>, route: Option<&str>) {
        let handler = route.unwrap_or("unknown");
        let status = error_status(error);
        let level = if is_client_error(&status) { Level::Warn } else { Level::Error };
        let duration = self.ctx.clock.now().millis() - self.start_time.millis();
        let mut event = request
            .event(&self.ctx, self.start_time)
            .with("status_code", status)
            .with("outcome", "error")
            .with("error", JsValue::Object(error_summary(error)))
            .with("duration_ms", duration as f64)
            .with("_msg", format!("{} {handler} (ERROR {})", request.method, error_name(error)));
        self.wide_context.apply_context(&mut event);
        record_request(&self.ctx, handler, request.method, &event);
        self.ctx.log.log(level, None, "", event);
    }
}
