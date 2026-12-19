use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};

use crate::constants::{CONFIG_PATH, DEFAULT_RESTIC, RESTIC_ENV_OVERRIDE};

pub fn restic_from_config(text: &str) -> Option<PathBuf> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.starts_with('#'))
        .filter_map(|line| line.split_once('='))
        .filter(|(key, _)| key.trim() == "restic")
        .map(|(_, value)| PathBuf::from(value.trim()))
        .next_back()
        .filter(|path| path.is_absolute())
}

fn trusted_config(path: &Path) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    if metadata.uid() != 0 || metadata.permissions().mode() & 0o022 != 0 {
        eprintln!("ignoring {}: it must be owned by root and writable only by root", path.display());
        return None;
    }
    std::fs::read_to_string(path).ok()
}

pub fn restic_path() -> PathBuf {
    if let Some(path) = std::env::var_os(RESTIC_ENV_OVERRIDE).map(PathBuf::from).filter(|path| path.is_absolute()) {
        return path;
    }
    trusted_config(Path::new(CONFIG_PATH))
        .and_then(|text| restic_from_config(&text))
        .unwrap_or_else(|| PathBuf::from(DEFAULT_RESTIC))
}

pub fn check_executable(path: &Path) -> Result<(), String> {
    let metadata = std::fs::metadata(path).map_err(|error| format!("{}: {error}", path.display()))?;
    if !metadata.is_file() || metadata.permissions().mode() & 0o001 == 0 {
        return Err(format!("{} is not an executable file for every user", path.display()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_restic_key() {
        let cases = [
            ("restic=/opt/restic\n", Some("/opt/restic")),
            ("# restic=/no\nrestic = /usr/local/bin/restic \n", Some("/usr/local/bin/restic")),
            ("restic=relative/restic\n", None),
            ("other=/x\n", None),
            ("restic=/a\nrestic=/b\n", Some("/b")),
        ];
        for (text, expected) in cases {
            assert_eq!(restic_from_config(text), expected.map(PathBuf::from), "{text:?}");
        }
    }
}
