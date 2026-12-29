use component::{Ctx, Error, Fields, Level, component};
use js_compat::JsObject;
use telemetry::error_fields;

#[component]
pub struct LoggerRepository {
    ctx: Ctx,
}

#[component]
impl LoggerRepository {
    pub fn new(ctx: Ctx) -> Self {
        Self { ctx }
    }

    pub fn debug(&self, message: &str) {
        self.write(Level::Debug, message, Fields::new());
    }

    pub fn info(&self, message: &str) {
        self.write(Level::Info, message, Fields::new());
    }

    pub fn warn(&self, message: &str) {
        self.write(Level::Warn, message, Fields::new());
    }

    pub fn error(&self, message: &str) {
        self.write(Level::Error, message, Fields::new());
    }

    #[js(name = "info")]
    pub fn info_fields(&self, fields: JsObject, #[js(optional)] message: Option<&str>) {
        self.write(Level::Info, message.unwrap_or_default(), fields);
    }

    #[js(name = "warn")]
    pub fn warn_fields(&self, fields: JsObject, #[js(optional)] message: Option<&str>) {
        self.write(Level::Warn, message.unwrap_or_default(), fields);
    }

    #[js(name = "warn")]
    pub fn warn_cause(&self, error: &Error, message: &str) {
        self.write(Level::Warn, message, error_fields(error));
    }

    #[js(name = "error")]
    pub fn error_cause(&self, error: &Error, message: &str) {
        self.write(Level::Error, message, error_fields(error));
    }

    fn write(&self, level: Level, message: &str, fields: Fields) {
        self.ctx.log.log(level, None, message, fields);
    }
}
