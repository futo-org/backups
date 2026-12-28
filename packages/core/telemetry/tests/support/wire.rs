use std::io::Read;

use js_compat::{JsValue, number_to_string, stringify};

use super::capture::CapturedRequest;

const HEADERS: [&str; 7] =
    ["authorization", "content-encoding", "content-type", "user-agent", "x-empty", "x-logs", "x-shared"];
const VOLATILE: [&str; 14] = [
    "host.name",
    "host.arch",
    "host.id",
    "service.instance.id",
    "process.pid",
    "process.executable.name",
    "process.executable.path",
    "process.command_args",
    "process.owner",
    "os.version",
    "os.type",
    "duration_ms",
    "timestamp",
    "process.command",
];

#[derive(Clone, Copy, Default)]
pub struct Style {
    pub timing: bool,
    pub summary: bool,
}

pub fn render_requests(requests: &[CapturedRequest], signal: &str, style: Style) -> Vec<Vec<String>> {
    let root = if signal == "logs" { "LogsRequest" } else { "MetricsRequest" };
    let selected: Vec<_> = requests.iter().filter(|request| request.signal == signal).collect();
    let bodies: Vec<_> = selected.iter().map(|request| plain_body(request)).collect();
    let ranks = if style.timing { ranked_times(&bodies, root) } else { Vec::new() };
    let mut render_time = |time: u64| match (style.timing, time % 1_000_000) {
        (true, _) => format!("#{}", ranks.binary_search(&time).unwrap()),
        (false, 0) => "T".to_owned(),
        (false, _) => "T+".to_owned(),
    };
    let mut rendered: Vec<Vec<String>> = selected
        .iter()
        .zip(&bodies)
        .map(|(request, body)| {
            let lines = render(body, root, &mut render_time).split('\n').map(str::to_owned).collect();
            let mut text = vec![headline(request)];
            text.extend(if style.summary { summary(lines) } else { lines });
            text
        })
        .collect();
    if signal == "logs" {
        rendered.sort_by_cached_key(|text| text.join("\n").encode_utf16().collect::<Vec<_>>());
    }
    rendered
}

fn plain_body(request: &CapturedRequest) -> Vec<u8> {
    if request.headers.get("content-encoding").map(String::as_str) != Some("gzip") {
        return request.body.clone();
    }
    let mut plain = Vec::new();
    flate2::read::GzDecoder::new(&request.body[..]).read_to_end(&mut plain).unwrap();
    plain
}

fn ranked_times(bodies: &[Vec<u8>], root: &str) -> Vec<u64> {
    let mut times = Vec::new();
    for body in bodies {
        render(body, root, &mut |time| {
            times.push(time);
            String::new()
        });
    }
    times.sort_unstable();
    times.dedup();
    times
}

fn headline(request: &CapturedRequest) -> String {
    let shown: Vec<_> =
        HEADERS.iter().filter_map(|name| Some(format!("{name}={}", request.headers.get(*name)?))).collect();
    format!("{} {} {}", request.method, request.path, shown.join(" "))
}

pub fn summary(lines: Vec<String>) -> Vec<String> {
    let mut summary = vec![format!("{} lines", lines.len())];
    summary.extend_from_slice(&lines[..lines.len().min(5)]);
    summary.extend_from_slice(&lines[lines.len().saturating_sub(25)..]);
    summary
}

fn schema(message: &str, field: u64) -> (&'static str, &'static str) {
    match (message, field) {
        ("LogsRequest", 1) => ("resourceLogs", "ResourceLogs"),
        ("ResourceLogs" | "ResourceMetrics", 1) => ("resource", "Resource"),
        ("ResourceLogs", 2) => ("scopeLogs", "ScopeLogs"),
        ("ScopeLogs" | "ScopeMetrics", 1) => ("scope", "Scope"),
        ("ScopeLogs", 2) => ("\nlogRecord", "LogRecord"),
        ("LogRecord", 1) => ("time", "time"),
        ("LogRecord", 2) => ("severity", "int"),
        ("LogRecord", 3) => ("severityText", "string"),
        ("LogRecord", 5) => ("body", "AnyValue"),
        ("LogRecord", 6) | ("Point", 7) | ("HistogramPoint", 9) | ("Resource", 1) => ("attribute", "KeyValue"),
        ("LogRecord", 7) | ("Resource", 2) => ("dropped", "int"),
        ("LogRecord", 11) => ("observed", "time"),
        ("MetricsRequest", 1) => ("resourceMetrics", "ResourceMetrics"),
        ("ResourceMetrics", 2) => ("scopeMetrics", "ScopeMetrics"),
        ("ScopeMetrics", 2) => ("\nmetric", "Metric"),
        ("Metric", 1) | ("Scope", 1) => ("name", "string"),
        ("Metric", 2) => ("description", "string"),
        ("Metric", 3) => ("unit", "string"),
        ("Metric", 5) => ("gauge", "Points"),
        ("Metric", 7) => ("sum", "Points"),
        ("Metric", 9) => ("histogram", "HistogramPoints"),
        ("Points", 1) => ("\n  point", "Point"),
        ("HistogramPoints", 1) => ("\n  point", "HistogramPoint"),
        ("Points" | "HistogramPoints", 2) => ("temporality", "int"),
        ("Points", 3) => ("monotonic", "int"),
        ("Point" | "HistogramPoint", 2) => ("start", "time"),
        ("Point" | "HistogramPoint", 3) => ("time", "time"),
        ("Point", 4) | ("AnyValue", 4) => ("double", "double"),
        ("HistogramPoint", 4) => ("count", "fixed"),
        ("HistogramPoint", 5) => ("sum", "double"),
        ("HistogramPoint", 6) => ("counts", "fixeds"),
        ("HistogramPoint", 7) => ("bounds", "doubles"),
        ("HistogramPoint", 11) => ("min", "double"),
        ("HistogramPoint", 12) => ("max", "double"),
        ("Scope", 2) => ("version", "string"),
        ("KeyValue", 1) => ("key", "string"),
        ("KeyValue", 2) => ("value", "AnyValue"),
        ("AnyValue", 1) => ("string", "string"),
        ("AnyValue", 2) => ("bool", "int"),
        ("AnyValue", 3) => ("int", "int"),
        ("AnyValue", 5) => ("array", "Array"),
        ("AnyValue", 6) => ("map", "Map"),
        ("Array", 1) => ("item", "AnyValue"),
        ("Map", 1) => ("entry", "KeyValue"),
        _ => panic!("unexpected field {field} in {message}"),
    }
}

enum Raw<'a> {
    Varint(u64),
    Bytes(&'a [u8]),
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn varint(&mut self) -> u64 {
        let mut value = 0;
        for shift in (0..).step_by(7) {
            let (byte, rest) = self.0.split_first().unwrap();
            self.0 = rest;
            value |= u64::from(byte & 0x7f) << shift;
            if *byte < 0x80 {
                break;
            }
        }
        value
    }

    fn take(&mut self, length: usize) -> &'a [u8] {
        let (taken, rest) = self.0.split_at(length);
        self.0 = rest;
        taken
    }
}

impl<'a> Iterator for Reader<'a> {
    type Item = (u64, Raw<'a>);

    fn next(&mut self) -> Option<Self::Item> {
        if self.0.is_empty() {
            return None;
        }
        let tag = self.varint();
        let value = match tag & 7 {
            0 => Raw::Varint(self.varint()),
            1 => Raw::Bytes(self.take(8)),
            2 => {
                let length = self.varint() as usize;
                Raw::Bytes(self.take(length))
            }
            wire_type => panic!("unexpected wire type {wire_type}"),
        };
        Some((tag >> 3, value))
    }
}

fn render(bytes: &[u8], message: &str, render_time: &mut dyn FnMut(u64) -> String) -> String {
    if let Some(shown) = (message == "KeyValue").then(|| render_special(bytes)).flatten() {
        return shown;
    }
    let mut parts = Vec::new();
    for (field, value) in Reader(bytes) {
        let (name, kind) = schema(message, field);
        let Raw::Bytes(nested) = value else {
            parts.push(format!("{name}:{}", render_scalar(kind, &value, render_time)));
            continue;
        };
        if !kind.starts_with(|first: char| first.is_ascii_uppercase()) {
            parts.push(format!("{name}:{}", render_scalar(kind, &value, render_time)));
            continue;
        }
        let body = render(nested, kind, render_time);
        if !(body.is_empty() && kind == "KeyValue") {
            parts.push(format!("{name}{{{body}}}"));
        }
    }
    parts.join(" ")
}

fn render_special(bytes: &[u8]) -> Option<String> {
    let mut fields = Reader(bytes).map(|(_, value)| match value {
        Raw::Bytes(value) => value,
        Raw::Varint(_) => panic!("malformed attribute"),
    });
    let (key, value) = (fields.next()?, fields.next()?);
    let key = std::str::from_utf8(key).unwrap();
    if key == "process.command" || key.starts_with("process.runtime.") {
        return Some(String::new());
    }
    if !VOLATILE.contains(&key) {
        return None;
    }
    let (field, _) = Reader(value).next()?;
    Some(format!("\"{key}\" {}:*", schema("AnyValue", field).0))
}

fn render_scalar(kind: &str, value: &Raw<'_>, render_time: &mut dyn FnMut(u64) -> String) -> String {
    let bytes = match value {
        Raw::Varint(value) => return value.cast_signed().to_string(),
        Raw::Bytes(bytes) => *bytes,
    };
    let fixed = |bytes: &[u8]| u64::from_le_bytes(bytes.try_into().unwrap());
    let double = |bytes: &[u8]| number_to_string(f64::from_bits(fixed(bytes)));
    match kind {
        "string" => render_string(std::str::from_utf8(bytes).unwrap()),
        "time" => render_time(fixed(bytes)),
        "fixed" => fixed(bytes).to_string(),
        "double" => double(bytes),
        "fixeds" => bytes.chunks(8).map(|chunk| fixed(chunk).to_string()).collect::<Vec<_>>().join(","),
        "doubles" => bytes.chunks(8).map(double).collect::<Vec<_>>().join(","),
        kind => panic!("unexpected kind {kind}"),
    }
}

fn render_string(text: &str) -> String {
    match uuid::Uuid::try_parse(text) {
        Ok(uuid) if text.len() == 36 && uuid.get_version_num() == 4 => "UUID".to_owned(),
        _ => stringify(&JsValue::String(text.to_owned())).unwrap(),
    }
}
