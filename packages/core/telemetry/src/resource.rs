use component::EnvSource;
use js_compat::JsObject;
use js_compat::uri::decode_uri_component;
use uuid::Uuid;

use crate::env;
use crate::otlp::proto::Writer;

const MAX_LENGTH: usize = 255;

pub(crate) fn encode(source: &dyn EnvSource) -> Vec<u8> {
    let mut merged = JsObject::new();
    let configured = JsObject::new().with("service.instance.id", hostname());
    let detected = detectors(source).into_iter().rev().map(|detector| detector.detect(source));
    for attributes in detected.chain([configured]) {
        for (key, value) in attributes.iter().filter(|(_, value)| !value.is_nullish()) {
            if !merged.contains_key(key) {
                merged.insert(key, value.clone());
            }
        }
    }
    let mut writer = Writer::default();
    for (key, value) in merged.iter() {
        writer.key_value(1, key, value, None);
    }
    writer.uint(2, 0);
    writer.into_bytes()
}

#[derive(Clone, Copy)]
enum Detector {
    Env,
    Host,
    Os,
    Process,
    ServiceInstance,
}

fn detectors(source: &dyn EnvSource) -> Vec<Detector> {
    let Some(names) = env::list(source, "OTEL_NODE_RESOURCE_DETECTORS") else {
        return vec![Detector::Env, Detector::Process, Detector::Host];
    };
    if names.iter().any(|name| name == "all") {
        return vec![Detector::Host, Detector::Os, Detector::ServiceInstance, Detector::Process, Detector::Env];
    }
    if names.iter().any(|name| name == "none") {
        return Vec::new();
    }
    let detector = |name: &String| match name.as_str() {
        "env" => Some(Detector::Env),
        "host" => Some(Detector::Host),
        "os" => Some(Detector::Os),
        "process" => Some(Detector::Process),
        "serviceinstance" => Some(Detector::ServiceInstance),
        _ => None,
    };
    names.iter().filter_map(detector).collect()
}

impl Detector {
    fn detect(self, source: &dyn EnvSource) -> JsObject {
        match self {
            Self::Env => env_attributes(source),
            Self::Host => JsObject::new()
                .with("host.name", hostname())
                .with("host.arch", architecture())
                .with("host.id", machine_id()),
            Self::Os => JsObject::new().with("os.type", platform()).with("os.version", os_release()),
            Self::Process => process_attributes(),
            Self::ServiceInstance => JsObject::new().with("service.instance.id", Uuid::new_v4().to_string()),
        }
    }
}

fn env_attributes(source: &dyn EnvSource) -> JsObject {
    let raw = env::string(source, "OTEL_RESOURCE_ATTRIBUTES").unwrap_or_default();
    let mut attributes = parse_attributes(&raw).unwrap_or_default();
    if let Some(service) = env::string(source, "OTEL_SERVICE_NAME") {
        attributes.insert("service.name", service);
    }
    attributes
}

fn parse_attributes(raw: &str) -> Option<JsObject> {
    raw.split(',').filter(|entry| !js_compat::trim(entry).is_empty()).map(parse_attribute).collect()
}

fn parse_attribute(entry: &str) -> Option<(String, String)> {
    let (key, value) = entry.split_once('=').filter(|(_, value)| !value.contains('='))?;
    if js_compat::trim(key).is_empty() {
        return None;
    }
    Some((decode(key)?, decode(value)?))
}

fn decode(text: &str) -> Option<String> {
    let decoded = decode_uri_component(js_compat::trim(text)).ok()?;
    (js_compat::utf16::len(&decoded) <= MAX_LENGTH).then(|| decoded.into_owned())
}

fn process_attributes() -> JsObject {
    let arguments: Vec<_> = std::env::args_os().map(|argument| argument.to_string_lossy().into_owned()).collect();
    let executable = std::env::current_exe().map(|path| path.to_string_lossy().into_owned()).unwrap_or_default();
    let command_args = std::iter::once(executable.clone()).chain(arguments.iter().skip(1).cloned()).collect::<Vec<_>>();
    JsObject::new()
        .with("process.pid", std::process::id())
        .with("process.executable.name", arguments.first().cloned().unwrap_or_default())
        .with("process.executable.path", executable)
        .with("process.command_args", command_args)
        .with("process.command", arguments.get(1).cloned())
        .with("process.owner", username())
}

fn architecture() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        "arm" => "arm32",
        "x86" => "ia32",
        "powerpc64" => "ppc64",
        other => other,
    }
}

fn platform() -> &'static str {
    match std::env::consts::OS {
        "macos" => "darwin",
        other => other,
    }
}

fn machine_id() -> Option<String> {
    if cfg!(target_os = "macos") {
        let registry = std::process::Command::new("ioreg").args(["-rd1", "-c", "IOPlatformExpertDevice"]).output().ok();
        let registry = String::from_utf8(registry?.stdout).ok()?;
        let line = registry.lines().find(|line| line.contains("IOPlatformUUID"))?;
        return Some(line.split_once("\" = \"")?.1.strip_suffix('"')?.to_owned());
    }
    ["/etc/machine-id", "/var/lib/dbus/machine-id"]
        .iter()
        .find_map(|path| std::fs::read_to_string(path).ok())
        .map(|id| js_compat::trim(&id).to_owned())
}

#[cfg(unix)]
pub fn hostname() -> String {
    nix::unistd::gethostname().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default()
}

#[cfg(unix)]
fn username() -> Option<String> {
    nix::unistd::User::from_uid(nix::unistd::getuid()).ok()?.map(|user| user.name)
}

#[cfg(unix)]
fn os_release() -> Option<String> {
    nix::sys::utsname::uname().ok().map(|name| name.release().to_string_lossy().into_owned())
}

#[cfg(not(unix))]
pub fn hostname() -> String {
    std::env::var("COMPUTERNAME").unwrap_or_default()
}

#[cfg(not(unix))]
fn username() -> Option<String> {
    std::env::var("USERNAME").ok()
}

#[cfg(not(unix))]
fn os_release() -> Option<String> {
    None
}
