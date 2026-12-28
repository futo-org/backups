use component::Error;
use js_compat::{JsObject, JsValue, number_to_string};

use super::messages;
use crate::js;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ResticExitCode {
    Success,
    CommandFailed,
    GoRuntimeError,
    IncompleteSourceData,
    RepositoryDoesNotExist,
    FailedToLockRepository,
    WrongPassword,
    Interrupted,
    Unknown,
}

impl From<Option<i32>> for ResticExitCode {
    fn from(code: Option<i32>) -> Self {
        match code {
            Some(0) => Self::Success,
            Some(1) => Self::CommandFailed,
            Some(2) => Self::GoRuntimeError,
            Some(3) => Self::IncompleteSourceData,
            Some(10) => Self::RepositoryDoesNotExist,
            Some(11) => Self::FailedToLockRepository,
            Some(12) => Self::WrongPassword,
            Some(130) => Self::Interrupted,
            _ => Self::Unknown,
        }
    }
}

impl ResticExitCode {
    pub fn into_result(self, stderr: &str) -> Result<(), Error> {
        let class = match self {
            Self::Success => return Ok(()),
            Self::GoRuntimeError => return Err(unparsed("ResticGoRuntimeError", stderr)),
            Self::Unknown => return Err(unparsed("ResticUnknownError", stderr)),
            Self::CommandFailed => "ResticCommandFailedError",
            Self::IncompleteSourceData => "ResticBackupCommandCouldNotReadSourceDataError",
            Self::RepositoryDoesNotExist => "ResticRepositoryDoesNotExistError",
            Self::FailedToLockRepository => "ResticFailedToLockRepositoryError",
            Self::WrongPassword => "ResticWrongPasswordError",
            Self::Interrupted => "ResticInterruptedError",
        };
        Err(parsed(class, stderr))
    }
}

fn unparsed(class: &'static str, stderr: &str) -> Error {
    Error::new(class, js::trim_end(stderr)).with_name("Error")
}

fn parsed(class: &'static str, stderr: &str) -> Error {
    let messages: Vec<JsValue> = js::trim_end(stderr).split('\n').map(parse_error_line).collect();
    let text = messages.iter().map(describe).collect::<Vec<_>>().join("\n");
    Error::new(class, text).with_name("Error").with_field("error", messages)
}

fn parse_error_line(line: &str) -> JsValue {
    js::json_parse(line)
        .and_then(|value| messages::ERROR.parse(&value))
        .unwrap_or_else(|_| JsObject::new().with("message_type", "raw").with("message", line).into())
}

fn describe(message: &JsValue) -> String {
    let text = |key: &str| message.get(key).and_then(JsValue::as_str);
    let own = text("message");
    match text("message_type") {
        Some("raw") => own.unwrap_or_default().to_owned(),
        Some("exit_error") => {
            let code = message.get("code").and_then(JsValue::as_f64).unwrap_or(f64::NAN);
            format!("Restic exited with code {}: {}", number_to_string(code), own.unwrap_or_default())
        }
        _ => {
            let detail = |label: &str, key: &str| {
                text(key).filter(|value| !value.is_empty()).map_or(String::new(), |value| format!(" {label} {value}"))
            };
            let nested = message.get("error").and_then(|error| error.get("message")).and_then(JsValue::as_str);
            let reason = nested.or(own).unwrap_or("unknown error");
            format!("Restic error{}{}: {reason}", detail("during", "during"), detail("on", "item"))
        }
    }
}
