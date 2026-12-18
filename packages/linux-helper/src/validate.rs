use std::collections::{BTreeMap, HashMap};

use crate::constants::{
    MAX_ARGS, MAX_ARGS_BYTES, MAX_BACKUP_PATHS, MAX_CONFIRM_REASON, MAX_ENV, MAX_MESSAGE_FDS, RESTIC_COMMAND,
    RESTIC_DEVICE_ID_FEATURE, RESTIC_FEATURES_ENV,
};

pub fn counts(folders: usize, writable: usize) -> Result<(), String> {
    if folders == 0 {
        return Err("no folders".into());
    }
    if folders + writable > MAX_BACKUP_PATHS {
        return Err(format!(
            "at most {MAX_BACKUP_PATHS} folders and writable paths together: one D-Bus message carries at most \
             {MAX_MESSAGE_FDS} file descriptors, and stdout and stderr take two"
        ));
    }
    Ok(())
}

pub fn probe_count(folders: usize) -> Result<(), String> {
    if folders > MAX_MESSAGE_FDS {
        return Err(format!(
            "at most {MAX_MESSAGE_FDS} folders: one D-Bus message carries at most {MAX_MESSAGE_FDS} file descriptors"
        ));
    }
    Ok(())
}

pub fn args(args: &[String]) -> Result<(), String> {
    if args.first().map(String::as_str) != Some(RESTIC_COMMAND) {
        return Err(format!("the first argument must be {RESTIC_COMMAND}"));
    }
    if args.len() > MAX_ARGS || args.iter().map(String::len).sum::<usize>() > MAX_ARGS_BYTES {
        return Err("too many arguments".into());
    }
    Ok(())
}

fn is_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|first| first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

pub fn restic_env(env: &HashMap<String, String>) -> Result<BTreeMap<String, String>, String> {
    if env.len() > MAX_ENV {
        return Err(format!("at most {MAX_ENV} environment variables"));
    }
    if let Some(name) = env.keys().find(|name| !is_env_name(name)) {
        return Err(format!("invalid environment variable name {name:?}"));
    }
    if env.iter().map(|(name, value)| name.len() + value.len()).sum::<usize>() > MAX_ARGS_BYTES {
        return Err("environment too large".into());
    }
    let mut merged: BTreeMap<String, String> = env.clone().into_iter().collect();
    let features = merge_features(merged.get(RESTIC_FEATURES_ENV).map(String::as_str));
    merged.insert(RESTIC_FEATURES_ENV.to_owned(), features);
    Ok(merged)
}

pub fn merge_features(existing: Option<&str>) -> String {
    let mut features: Vec<&str> = existing
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|feature| !feature.is_empty())
        .filter(|feature| feature.split('=').next() != Some(RESTIC_DEVICE_ID_FEATURE))
        .collect();
    features.push(RESTIC_DEVICE_ID_FEATURE);
    features.join(",")
}

pub fn confirm_reason(reason: &str) -> Result<(), String> {
    if reason.chars().count() > MAX_CONFIRM_REASON || reason.chars().any(char::is_control) {
        return Err("invalid reason".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn requires_backup_as_the_command() {
        let cases = [
            (strings(&["backup", "--json", "/home/alice"]), true),
            (strings(&["backup"]), true),
            (strings(&["restore", "latest"]), false),
            (strings(&["--json", "backup"]), false),
            (strings(&[]), false),
        ];
        for (arguments, expected) in cases {
            assert_eq!(args(&arguments).is_ok(), expected, "{arguments:?}");
        }
        assert!(args(&vec!["backup".to_owned(); MAX_ARGS + 1]).is_err());
        assert!(args(&strings(&["backup", &"x".repeat(MAX_ARGS_BYTES + 1)])).is_err());
    }

    #[test]
    fn limits_folder_counts() {
        assert!(counts(1, 0).is_ok());
        assert!(counts(0, 0).is_err());
        assert!(counts(MAX_BACKUP_PATHS, 0).is_ok());
        assert!(counts(12, 2).is_ok());
        assert!(counts(12, 3).unwrap_err().contains("at most 14 folders and writable paths together"));
        assert!(counts(MAX_BACKUP_PATHS + 1, 0).is_err());
        assert!(probe_count(MAX_MESSAGE_FDS).is_ok());
        assert!(probe_count(MAX_MESSAGE_FDS + 1).is_err());
    }

    #[test]
    fn validates_environment_names() {
        let env = |name: &str| HashMap::from([(name.to_owned(), "value".to_owned())]);
        for (name, expected) in
            [("RESTIC_PASSWORD", true), ("_X1", true), ("1X", false), ("A=B", false), ("", false), ("A B", false)]
        {
            assert_eq!(restic_env(&env(name)).is_ok(), expected, "{name:?}");
        }
    }

    #[test]
    fn always_enables_device_id_for_hardlinks() {
        let cases = [
            (None, "device-id-for-hardlinks"),
            (Some(""), "device-id-for-hardlinks"),
            (Some("explicit-s3-anonymous-auth"), "explicit-s3-anonymous-auth,device-id-for-hardlinks"),
            (Some("device-id-for-hardlinks=false, a=true"), "a=true,device-id-for-hardlinks"),
            (Some("device-id-for-hardlinks"), "device-id-for-hardlinks"),
        ];
        for (existing, expected) in cases {
            assert_eq!(merge_features(existing), expected, "{existing:?}");
        }
        let env = restic_env(&HashMap::from([("RESTIC_PASSWORD".to_owned(), "secret".to_owned())])).unwrap();
        assert_eq!(env.get(RESTIC_FEATURES_ENV).map(String::as_str), Some("device-id-for-hardlinks"));
        assert_eq!(env.get("RESTIC_PASSWORD").map(String::as_str), Some("secret"));
    }

    #[test]
    fn rejects_control_characters_in_reasons() {
        assert!(confirm_reason("Show the recovery key").is_ok());
        assert!(confirm_reason("line\nbreak").is_err());
        assert!(confirm_reason(&"x".repeat(MAX_CONFIRM_REASON + 1)).is_err());
    }
}
