use std::collections::VecDeque;

use component::{Error, Result};
use js_compat::{JsValue, stringify};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Flag,
    Text,
}

/// `parseArgs({ allowPositionals: true, options })` for options without short names.
pub struct Arguments {
    pub positionals: Vec<String>,
    options: Vec<(&'static str, Option<String>)>,
}

fn invalid(code: &str, message: String) -> Error {
    Error::type_error(message).with_code(code).with_field("code", code)
}

fn unknown(name: &str) -> Error {
    let quoted = stringify(&JsValue::from(name)).unwrap_or_default();
    invalid(
        "ERR_PARSE_ARGS_UNKNOWN_OPTION",
        format!(
            "Unknown option '{name}'. To specify a positional argument starting with a '-', place it at the end of the \
             command after '--', as in '-- {quoted}"
        ),
    )
}

fn invalid_value(message: String) -> Error {
    invalid("ERR_PARSE_ARGS_INVALID_OPTION_VALUE", message)
}

fn is_option_like(argument: &str) -> bool {
    argument.len() > 1 && argument.starts_with('-')
}

/// `--name=value`; the name has at least one character, which may be an equals sign.
fn split_value(option: &str) -> (&str, Option<&str>) {
    let first = option.chars().next().map_or(0, char::len_utf8);
    match option[first..].split_once('=') {
        Some((rest, value)) => (&option[..first + rest.len()], Some(value)),
        None => (option, None),
    }
}

fn text_value(name: &str, given: Option<&str>, rest: &mut VecDeque<String>) -> Result<String> {
    if let Some(value) = given {
        return Ok(value.to_owned());
    }
    let value = rest.pop_front().ok_or_else(|| invalid_value(format!("Option '--{name} <value>' argument missing")))?;
    if is_option_like(&value) {
        return Err(invalid_value(format!(
            "Option '--{name}' argument is ambiguous.\nDid you forget to specify the option argument for '--{name}'?\n\
             To specify an option argument starting with a dash use '--{name}=-XYZ'."
        )));
    }
    Ok(value)
}

impl Arguments {
    pub fn parse(arguments: impl Iterator<Item = String>, known: &[(&'static str, Kind)]) -> Result<Self> {
        let mut rest: VecDeque<String> = arguments.collect();
        let mut parsed = Self { positionals: Vec::new(), options: Vec::new() };
        while let Some(argument) = rest.pop_front() {
            if argument == "--" {
                parsed.positionals.extend(rest);
                break;
            }
            if !is_option_like(&argument) {
                parsed.positionals.push(argument);
                continue;
            }
            let Some(option) = argument.strip_prefix("--") else {
                return Err(unknown(&argument.chars().take(2).collect::<String>()));
            };
            let (name, given) = split_value(option);
            let (name, kind) =
                *known.iter().find(|(known, _)| *known == name).ok_or_else(|| unknown(&format!("--{name}")))?;
            let value = match kind {
                Kind::Text => Some(text_value(name, given, &mut rest)?),
                Kind::Flag if given.is_some() => {
                    return Err(invalid_value(format!("Option '--{name}' does not take an argument")));
                }
                Kind::Flag => None,
            };
            parsed.options.push((name, value));
        }
        Ok(parsed)
    }

    pub fn has(&self, name: &str) -> bool {
        self.options.iter().any(|(given, _)| *given == name)
    }

    pub fn all(&self, name: &str) -> Vec<String> {
        let given = self.options.iter().filter(|(given, _)| *given == name);
        given.filter_map(|(_, value)| value.clone()).collect()
    }

    /// The last one given, unless it is empty.
    pub fn text(&self, name: &str) -> Option<String> {
        self.all(name).pop().filter(|value| !value.is_empty())
    }

    pub fn positional(&self) -> Option<&str> {
        self.positionals.first().map(String::as_str).filter(|path| !path.is_empty())
    }
}
