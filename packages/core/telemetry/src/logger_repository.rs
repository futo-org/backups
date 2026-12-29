use component::{Ctx, Fields, Level, LogValue, component};
use js_compat::{JsObject, JsValue};

use crate::errors::error_fields;

/// Every method takes what the one of pino takes: a message, or an error or fields and then a message.
#[component]
pub struct LoggerRepository {
    ctx: Ctx,
}

#[component]
impl LoggerRepository {
    pub fn new(ctx: Ctx) -> Self {
        Self { ctx }
    }

    pub fn debug(&self, subject: LogValue, #[js(optional)] message: Option<LogValue>) {
        self.write(Level::Debug, subject, message);
    }

    pub fn info(&self, subject: LogValue, #[js(optional)] message: Option<LogValue>) {
        self.write(Level::Info, subject, message);
    }

    pub fn warn(&self, subject: LogValue, #[js(optional)] message: Option<LogValue>) {
        self.write(Level::Warn, subject, message);
    }

    pub fn error(&self, subject: LogValue, #[js(optional)] message: Option<LogValue>) {
        self.write(Level::Error, subject, message);
    }

    fn write(&self, level: Level, subject: LogValue, message: Option<LogValue>) {
        let message = match &message {
            Some(LogValue::Value(JsValue::String(message))) => message,
            _ => "",
        };
        let (fields, message) = match &subject {
            LogValue::Value(JsValue::String(subject)) => (Fields::new(), subject.as_str()),
            LogValue::Error(error) => (error_fields(error), message),
            LogValue::Value(JsValue::Object(fields)) => (fields.clone(), message),
            LogValue::Value(_) => (JsObject::new(), message),
        };
        self.ctx.log.log(level, None, message, fields);
    }
}
