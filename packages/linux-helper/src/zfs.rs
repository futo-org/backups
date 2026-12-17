use std::path::Path;

use crate::constants::{ZFS_JOB_PROPERTY, ZFS_SNAPSHOT_PREFIX};
use crate::tool;

pub fn is_dataset_name(name: &str) -> bool {
    name.chars().next().is_some_and(|first| first.is_ascii_alphanumeric())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || "_-:./ ".contains(c))
        && !name.contains("//")
        && !name.ends_with('/')
}

pub fn pool_of(dataset: &str) -> &str {
    dataset.split('/').next().unwrap_or(dataset)
}

pub fn snapshot_name(job: &str) -> String {
    format!("{ZFS_SNAPSHOT_PREFIX}{job}")
}

pub fn is_job_snapshot(full: &str, job: &str) -> bool {
    full.split_once('@').is_some_and(|(dataset, name)| is_dataset_name(dataset) && name == snapshot_name(job))
}

pub fn snapshot(datasets: &[String], job: &str) -> Result<(), String> {
    let property = format!("{ZFS_JOB_PROPERTY}={job}");
    let name = snapshot_name(job);
    let mut args = vec!["snapshot".to_owned(), "-o".to_owned(), property];
    args.extend(datasets.iter().map(|dataset| format!("{dataset}@{name}")));
    tool::run("zfs", &args).map(drop)
}

pub fn mount_snapshot(full: &str, target: &Path) -> Result<(), String> {
    let target = target.to_str().ok_or("staging path is not UTF-8")?;
    tool::run("mount", &["-n", "-t", "zfs", "-o", "ro", full, target]).map(drop)
}

pub fn job_property(full: &str) -> Result<Option<String>, String> {
    match tool::run("zfs", &["get", "-H", "-p", "-o", "value", ZFS_JOB_PROPERTY, full]) {
        Ok(value) => Ok(Some(value.trim().to_owned()).filter(|value| value != "-")),
        Err(error) if error.contains("does not exist") => Ok(None),
        Err(error) => Err(error),
    }
}

pub fn destroy(full: &str) -> Result<(), String> {
    tool::run("zfs", &["destroy", full]).map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_dataset_names() {
        let cases = [
            ("rpool/USERDATA/alice_x1y2", true),
            ("tank/My Files", true),
            ("tank", true),
            ("-oops", false),
            ("tank//a", false),
            ("tank/a/", false),
            ("tank/a@snap", false),
            ("", false),
        ];
        for (name, expected) in cases {
            assert_eq!(is_dataset_name(name), expected, "{name:?}");
        }
    }

    #[test]
    fn recognises_job_snapshots() {
        assert!(is_job_snapshot("tank/home@futo-backups-0123456789abcdef", "0123456789abcdef"));
        assert!(!is_job_snapshot("tank/home@futo-backups-0123456789abcdee", "0123456789abcdef"));
        assert!(!is_job_snapshot("tank/home@autosnap_2026", "0123456789abcdef"));
        assert!(!is_job_snapshot("tank/home", "0123456789abcdef"));
    }

    #[test]
    fn finds_the_pool() {
        assert_eq!(pool_of("rpool/USERDATA/alice"), "rpool");
        assert_eq!(pool_of("tank"), "tank");
    }
}
