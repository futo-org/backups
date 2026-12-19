use zbus::{DeserializeDict, SerializeDict, Type};

use crate::journal::PendingUnit;
use crate::model::Source;
use crate::plan::Row;

#[derive(SerializeDict, DeserializeDict, Type, Clone, Debug, Default, PartialEq)]
#[zbus(signature = "a{sv}")]
pub struct ProbeNested {
    pub path: String,
    pub filesystem: String,
    pub method: String,
    pub snapshot: bool,
    pub source: String,
    pub reason: String,
    pub detail: String,
}

#[derive(SerializeDict, DeserializeDict, Type, Clone, Debug, Default, PartialEq)]
#[zbus(signature = "a{sv}")]
pub struct ProbeFolder {
    pub path: String,
    pub filesystem: String,
    pub method: String,
    pub snapshot: bool,
    pub reason: String,
    pub detail: String,
    pub nested: Vec<ProbeNested>,
}

#[derive(SerializeDict, DeserializeDict, Type, Clone, Debug, Default, PartialEq)]
#[zbus(signature = "a{sv}")]
pub struct FinishedFolder {
    pub path: String,
    pub source: String,
    pub reason: String,
    pub filesystem: String,
    pub detail: String,
    pub nested: bool,
}

#[derive(SerializeDict, DeserializeDict, Type, Clone, Debug, PartialEq)]
#[zbus(signature = "a{sv}")]
pub struct FinishedCleanup {
    pub status: String,
    pub units: Vec<CleanupUnit>,
}

#[derive(SerializeDict, DeserializeDict, Type, Clone, Debug, PartialEq)]
#[zbus(signature = "a{sv}")]
pub struct CleanupUnit {
    pub path: String,
    pub reason: String,
}

impl From<Vec<PendingUnit>> for FinishedCleanup {
    fn from(pending: Vec<PendingUnit>) -> Self {
        let status = if pending.is_empty() { "removed" } else { "pending-retry" };
        Self {
            status: status.into(),
            units: pending.into_iter().map(|unit| CleanupUnit { path: unit.path, reason: unit.reason }).collect(),
        }
    }
}

fn reason(row: &Row) -> (String, String) {
    row.problem.as_ref().map(|problem| (problem.reason.as_str().to_owned(), problem.detail.clone())).unwrap_or_default()
}

fn path(row: &Row) -> String {
    row.path.to_string_lossy().into_owned()
}

pub fn probe_folders(rows: &[Row], folders: usize) -> Vec<ProbeFolder> {
    let mut result: Vec<ProbeFolder> = rows[..folders]
        .iter()
        .map(|row| {
            let (reason, detail) = reason(row);
            ProbeFolder {
                path: path(row),
                filesystem: row.filesystem.clone(),
                method: row.method.as_str().to_owned(),
                snapshot: row.snapshot(),
                reason,
                detail,
                nested: Vec::new(),
            }
        })
        .collect();
    for row in &rows[folders..] {
        let owner = rows[..folders]
            .iter()
            .enumerate()
            .filter(|(_, folder)| row.path.starts_with(&folder.path))
            .max_by_key(|(_, folder)| folder.path.as_os_str().len())
            .map(|(index, _)| index);
        let Some(owner) = owner.map(|index| &mut result[index]) else {
            continue;
        };
        let (reason, detail) = reason(row);
        owner.nested.push(ProbeNested {
            path: path(row),
            filesystem: row.filesystem.clone(),
            method: row.method.as_str().to_owned(),
            snapshot: row.snapshot(),
            source: row.source.as_str().to_owned(),
            reason,
            detail,
        });
    }
    result
}

pub fn finished_folders(rows: &[Row]) -> Vec<FinishedFolder> {
    rows.iter()
        .map(|row| {
            let (reason, detail) = if row.source == Source::Snapshot { Default::default() } else { reason(row) };
            FinishedFolder {
                path: path(row),
                source: row.source.as_str().to_owned(),
                reason,
                filesystem: row.filesystem.clone(),
                detail,
                nested: row.nested,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Method, NotSnapshotted, Reason};
    use std::path::PathBuf;

    fn row(path: &str, source: Source, problem: Option<NotSnapshotted>, nested: bool) -> Row {
        Row { path: PathBuf::from(path), filesystem: "btrfs".into(), method: Method::Btrfs, source, problem, nested }
    }

    #[test]
    fn groups_nested_rows_under_their_folder() {
        let rows = vec![
            row("/home/alice", Source::Snapshot, None, false),
            row("/home/alice/Documents", Source::Snapshot, None, false),
            row(
                "/home/alice/nas",
                Source::Skipped,
                Some(NotSnapshotted::new(Reason::Network, "network filesystem")),
                true,
            ),
            row("/home/alice/Documents/vm", Source::Snapshot, None, true),
        ];
        let probe = probe_folders(&rows, 2);
        assert_eq!(
            probe[0].nested.iter().map(|nested| nested.path.as_str()).collect::<Vec<_>>(),
            vec!["/home/alice/nas"]
        );
        assert_eq!(probe[1].nested[0].path, "/home/alice/Documents/vm");
        assert_eq!(probe[0].nested[0].reason, "network");
        assert_eq!(probe[0].nested[0].source, "skipped");
        assert!(probe[0].snapshot);
    }

    #[test]
    fn groups_nested_rows_under_non_utf8_folders() {
        use std::os::unix::ffi::OsStringExt;
        let folder = PathBuf::from(std::ffi::OsString::from_vec(b"/home/alice/caf\xe9".to_vec()));
        let mut nested = row("/", Source::Snapshot, None, true);
        nested.path = folder.join("vm");
        let mut top = row("/", Source::Snapshot, None, false);
        top.path = folder;
        let probe = probe_folders(&[top, nested], 1);
        assert_eq!(probe[0].nested.len(), 1);
    }

    #[test]
    fn reports_finished_rows_with_reasons_only_when_not_snapshotted() {
        let rows = vec![
            row("/home/alice", Source::Snapshot, Some(NotSnapshotted::error("stale")), false),
            row(
                "/home/alice/data",
                Source::Live,
                Some(NotSnapshotted::new(Reason::NoSnapshots, "ext4 has no disk snapshots")),
                true,
            ),
        ];
        let finished = finished_folders(&rows);
        assert_eq!(finished[0].reason, "");
        assert_eq!(finished[1].reason, "no-snapshots");
        assert_eq!(finished[1].source, "live");
        assert!(finished[1].nested);
    }

    #[test]
    fn cleanup_carries_pending_paths_and_reasons() {
        let cleanup = FinishedCleanup::from(vec![PendingUnit {
            path: "tank/home@futo-backups-0123456789abcdef".into(),
            reason: "ZFS pool is not imported".into(),
        }]);
        let message = zbus::Message::signal("/job", "org.futo.Backups.Helper1.Job", "Cleanup").build(&cleanup).unwrap();
        let decoded: FinishedCleanup = message.body().deserialize().unwrap();

        assert_eq!(decoded.status, "pending-retry");
        assert_eq!(decoded.units, cleanup.units);
        assert_eq!(FinishedCleanup::from(Vec::new()).status, "removed");
    }

    #[test]
    fn serializes_as_string_variant_dicts() {
        assert_eq!(ProbeFolder::SIGNATURE, "a{sv}");
        assert_eq!(FinishedFolder::SIGNATURE, "a{sv}");
    }
}
