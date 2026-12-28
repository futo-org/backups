use js_compat::{JsValue, stringify};
use regex::{Captures, Regex};

const SHUTDOWN: &str = "SDK shut down successfully\n";

pub fn normalise(text: &str) -> Vec<String> {
    let pid = std::process::id();
    let hostname = stringify(&JsValue::String(telemetry::hostname())).unwrap();
    let text = text
        .replace(&format!("\"pid\":{pid},\"hostname\":{hostname}"), "\"pid\":P,\"hostname\":\"H\"")
        .replace(&format!("({pid})"), "(P)")
        .replace(&format!("/{pid})"), "/P)")
        .replace(&format!("[Nest] {pid} "), "[Nest] P ");
    let patterns = [
        (r#""time":\d{13}"#, r#""time":T"#),
        (r"(?m)^\[\d\d:\d\d:\d\d\.\d{3}\]", "[T]"),
        (r"\d\d/\d\d/\d{4}, \d{1,2}:\d\d:\d\d [AP]M", "NOW"),
        (r#"(timestamp"?(?:\x1b\[39m)?: ?)"[^"]*""#, r#"$1"T""#),
        (r#"(duration_ms"?(?:\x1b\[39m)?: ?)\d+"#, "${1}D"),
        (r"[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}", "UUID"),
    ];
    let text = patterns.iter().fold(text, |text, (pattern, replacement)| {
        let expand = |captures: &Captures<'_>| {
            let mut out = String::new();
            captures.expand(replacement, &mut out);
            out
        };
        Regex::new(pattern).unwrap().replace_all(&text, expand).into_owned()
    });
    let text = if text.contains(SHUTDOWN) { text.replacen(SHUTDOWN, "", 1) + SHUTDOWN } else { text };
    text.split('\n').map(str::to_owned).collect()
}
