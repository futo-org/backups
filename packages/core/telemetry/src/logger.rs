use std::sync::Arc;

use component::{Fields, Level, LogSink};
use js_compat::{JsValue, stringify};

use crate::errors::own_message;
use crate::now_millis;
use crate::otlp::logs::{LogProcessor, LogRecord};
use crate::output::Output;
use crate::pretty::Pretty;

pub struct Logger {
    bindings: String,
    pretty: Option<Pretty>,
    output: Arc<dyn Output>,
    processor: Option<Arc<LogProcessor>>,
}

impl Logger {
    pub(crate) fn new(
        hostname: &str,
        pretty: Option<Pretty>,
        output: Arc<dyn Output>,
        processor: Option<Arc<LogProcessor>>,
    ) -> Self {
        let bindings = format!(",\"pid\":{},\"hostname\":{}", std::process::id(), json(&hostname.into()));
        Self { bindings, pretty, output, processor }
    }

    pub fn write(&self, level: Level, fields: Fields, message: Option<&str>) {
        if level < Level::Info {
            return;
        }
        let time = now_millis();
        let message = message.or_else(|| implied_message(&fields)).map(str::to_owned);
        if let Some(processor) = &self.processor {
            processor.emit(&LogRecord { level, time, fields: &fields, message: message.as_deref() });
        }
        let line = self.line(level, time, fields, message);
        match &self.pretty {
            Some(pretty) => self.output.stdout(&pretty.line(&line)),
            None => self.output.stdout(&line),
        }
    }

    fn line(&self, level: Level, time: i64, fields: Fields, message: Option<String>) -> String {
        let fields = json(&JsValue::Object(fields));
        let message = message.map(|message| json(&JsValue::String(message)));
        let mut line = String::with_capacity(64 + self.bindings.len() + fields.len());
        line.push_str("{\"level\":");
        line.push_str(&number(level).to_string());
        line.push_str(",\"time\":");
        line.push_str(&time.to_string());
        line.push_str(&self.bindings);
        if fields.len() > 2 {
            line.push(',');
            line.push_str(&fields[1..fields.len() - 1]);
        }
        if let Some(message) = message {
            line.push_str(",\"msg\":");
            line.push_str(&message);
        }
        line.push_str("}\n");
        line
    }
}

impl LogSink for Logger {
    fn log(&self, level: Level, _context: Option<&str>, message: &str, fields: Fields) {
        self.write(level, fields, Some(message).filter(|message| !message.is_empty()));
    }
}

fn implied_message(fields: &Fields) -> Option<&str> {
    if fields.get("msg").is_some_and(|message| !message.is_undefined()) {
        return None;
    }
    own_message(fields.get("err")?.as_object()?)
}

fn json(value: &JsValue) -> String {
    stringify(value).unwrap_or_default()
}

fn number(level: Level) -> u8 {
    match level {
        Level::Trace => 10,
        Level::Debug => 20,
        Level::Info => 30,
        Level::Warn => 40,
        Level::Error => 50,
        Level::Fatal => 60,
    }
}
