use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::thread::available_parallelism;

use component::{BoxFuture, EnvSource, Os, Random, Tasks};
use js_compat::{JsValue, local_zone_name};

pub struct NativeEnv;

impl EnvSource for NativeEnv {
    fn get(&self, name: &str) -> JsValue {
        if name.is_empty() || name.contains(['=', '\0']) {
            return JsValue::Undefined;
        }
        env::var_os(name).map_or(JsValue::Undefined, |value| (&*value.to_string_lossy()).into())
    }
}

pub struct NativeRandom;

impl Random for NativeRandom {
    fn fill(&self, buffer: &mut [u8]) {
        getrandom::fill(buffer).expect("the system provides random bytes");
    }
}

pub struct NativeTasks;

impl Tasks for NativeTasks {
    fn spawn(&self, task: BoxFuture<'static, ()>) {
        tokio::spawn(task);
    }
}

const LOCAL_TIME: &str = "/etc/localtime";
const ZONE_DATABASE: &str = "/usr/share/zoneinfo";

pub struct NativeOs;

impl Os for NativeOs {
    /// Empty when `Intl` has no name for the zone, for which it says `undefined`.
    fn time_zone(&self) -> String {
        match env::var_os("TZ") {
            Some(variable) => local_zone_name(&variable.to_string_lossy()).unwrap_or_default().to_owned(),
            None => installed_zone().unwrap_or_else(|| "UTC".to_owned()),
        }
    }

    fn available_parallelism(&self) -> usize {
        available_parallelism().map_or(1, usize::from)
    }

    fn hostname(&self) -> String {
        gethostname::gethostname().to_string_lossy().into_owned()
    }
}

/// The zone `/etc/localtime` is a link to, or a copy of.
#[cfg(unix)]
fn installed_zone() -> Option<String> {
    let target = fs::canonicalize(LOCAL_TIME).ok()?;
    let target = target.to_string_lossy();
    if let Some((_, name)) = target.rsplit_once("/zoneinfo/") {
        return local_zone_name(name).map(str::to_owned);
    }
    let copied = fs::read(LOCAL_TIME).ok()?;
    let file = zone_file(Path::new(ZONE_DATABASE), &copied)?;
    let name = file.strip_prefix(ZONE_DATABASE).ok()?.to_str()?;
    local_zone_name(name).map(str::to_owned)
}

#[cfg(not(unix))]
fn installed_zone() -> Option<String> {
    iana_time_zone::get_timezone().ok()
}

/// ICU takes the first file with the same contents, in the order of the directory.
#[cfg(unix)]
fn zone_file(directory: &Path, contents: &[u8]) -> Option<PathBuf> {
    fs::read_dir(directory).ok()?.flatten().find_map(|entry| {
        let (path, name) = (entry.path(), entry.file_name());
        if path.is_dir() {
            return zone_file(&path, contents);
        }
        let is_zone = name != "posixrules" && name != "localtime";
        (is_zone && fs::read(&path).is_ok_and(|known| known == contents)).then_some(path)
    })
}

#[cfg(test)]
mod tests {
    use super::zone_file;

    #[test]
    fn a_copied_zone_is_recognized() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::create_dir(directory.path().join("Europe")).unwrap();
        for (name, contents) in [("posixrules", "paris"), ("UTC", "utc"), ("Europe/Paris", "paris")] {
            std::fs::write(directory.path().join(name), contents).unwrap();
        }
        let found = zone_file(directory.path(), b"paris").unwrap();
        assert_eq!(found, directory.path().join("Europe/Paris"));
        assert_eq!(zone_file(directory.path(), b"berlin"), None);
    }
}
