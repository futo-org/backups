use std::path::Path;

use crate::constants::{ZFS_JOB_PROPERTY, ZFS_SNAPSHOT_PREFIX};
use crate::journal::{Item, Removal};
use crate::snapshot::JournalSink;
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

pub fn snapshot(snapshots: &[String], job: &str, journal: &dyn JournalSink) -> Result<(), String> {
    snapshot_with(snapshots, job, journal, |program, args| tool::run(program, args))
}

fn snapshot_with(
    snapshots: &[String],
    job: &str,
    journal: &dyn JournalSink,
    run: impl Fn(&str, &[&str]) -> Result<String, String>,
) -> Result<(), String> {
    let Some(first) = snapshots.first() else {
        return Ok(());
    };
    let pool = pool_of(first.split_once('@').ok_or("invalid ZFS snapshot name")?.0);
    let pool_guid = run("zpool", &["get", "-H", "-p", "-o", "value", "guid", pool])?;
    let pool_guid = guid(pool_guid.strip_suffix('\n').unwrap_or(&pool_guid))?;
    let journal_error = |error: std::io::Error| format!("journal: {error}");
    let intent = |snapshot: &str| Item::Zfs {
        snapshot: snapshot.into(),
        pool_guid: Some(pool_guid.into()),
        snapshot_guid: None,
        createtxg: None,
    };
    for snapshot in snapshots {
        journal.record(job, intent(snapshot)).map_err(journal_error)?;
    }
    let property = format!("{ZFS_JOB_PROPERTY}={job}");
    let mut args = vec!["snapshot", "-o", &property];
    args.extend(snapshots.iter().map(String::as_str));
    run("zfs", &args)?;

    let mut batch_txg = None;
    let mut identify = |snapshot: &str| {
        let (snapshot_guid, createtxg) =
            lookup_identity(snapshot, &run)?.ok_or("ZFS did not report the new snapshot")?;
        if local_job_property(snapshot, job, &run)? != Some(true) {
            return Err("new snapshot does not have the helper's local job property".into());
        }
        if batch_txg.get_or_insert_with(|| createtxg.clone()) != &createtxg {
            return Err("ZFS snapshots were created in different transactions".into());
        }
        let identified = Item::Zfs {
            snapshot: snapshot.into(),
            pool_guid: Some(pool_guid.into()),
            snapshot_guid: Some(snapshot_guid),
            createtxg: Some(createtxg),
        };
        journal.replace(job, &intent(snapshot), identified).map_err(journal_error)
    };
    let mut first_error = None;
    for snapshot in snapshots {
        if let Err(error) = identify(snapshot) {
            first_error.get_or_insert(error);
        }
    }
    first_error.map_or(Ok(()), Err)
}

pub fn mount_snapshot(full: &str, target: &Path) -> Result<(), String> {
    let target = target.to_str().ok_or("staging path is not UTF-8")?;
    tool::run("mount", &["-n", "-t", "zfs", "-o", "ro", full, target]).map(drop)
}

const POOL_NOT_IMPORTED: &str = "ZFS pool is not imported";
const POOL_CHANGED: &str = "ZFS pool name changed during cleanup";
const IDENTITY_UNKNOWN: &str = "could not verify the ZFS snapshot identity";
const SNAPSHOT_MOVED: &str = "ZFS snapshot moved during cleanup";

pub fn remove(item: &Item, job: &str) -> Result<Removal, String> {
    remove_with(item, job, |program, args| tool::run(program, args))
}

fn remove_with(
    item: &Item,
    job: &str,
    run: impl Fn(&str, &[&str]) -> Result<String, String>,
) -> Result<Removal, String> {
    let Item::Zfs { snapshot, snapshot_guid, pool_guid, createtxg } = item else {
        return Err("not a ZFS snapshot".into());
    };
    let (dataset, _) = snapshot.split_once('@').ok_or("invalid ZFS snapshot name")?;
    let resolve_pool = || imported_pool(pool_of(dataset), pool_guid.as_deref(), &run);
    let Some(pool) = resolve_pool()? else {
        return Ok(Removal::Pending(POOL_NOT_IMPORTED));
    };
    let unchanged_pool = || -> Result<Option<Removal>, String> {
        match resolve_pool()? {
            None => Ok(Some(Removal::Pending(POOL_NOT_IMPORTED))),
            Some(name) if name != pool => Ok(Some(Removal::Pending(POOL_CHANGED))),
            Some(_) => Ok(None),
        }
    };

    let legacy = pool_guid.is_none() && snapshot_guid.is_none() && createtxg.is_none();
    if pool == pool_of(dataset) {
        let same_snapshot = match (snapshot_guid, createtxg) {
            (Some(expected_id), Some(expected_txg)) => {
                lookup_identity(snapshot, &run)?.is_some_and(|(id, txg)| &id == expected_id && &txg == expected_txg)
            }
            _ => legacy,
        };
        if same_snapshot {
            match local_job_property(snapshot, job, &run)? {
                Some(true) => {
                    if let Some(pending) = unchanged_pool()? {
                        return Ok(pending);
                    }
                    return match run("zfs", &["destroy", snapshot]) {
                        Ok(_) => Ok(Removal::Removed),
                        Err(error) => unchanged_pool().ok().flatten().ok_or(error),
                    };
                }
                Some(false) => return Err("snapshot does not have the helper's local job property".into()),
                None => {}
            }
        }
    }

    if legacy {
        return Ok(unchanged_pool()?.unwrap_or(Removal::Absent));
    }
    if let Some(pending) = unchanged_pool()? {
        return Ok(pending);
    }
    for _ in 0..2 {
        let output = match run("zfs", &["list", "-H", "-p", "-t", "snapshot", "-o", "name,guid,createtxg", "-r", &pool])
        {
            Ok(output) => output,
            Err(error) => return unchanged_pool().ok().flatten().ok_or(error),
        };
        let mut found = None;
        let mut uncertain = None;
        for line in output.split_terminator('\n') {
            let (candidate, id, txg) = parse_identity(line)?;
            if !candidate.split_once('@').is_some_and(|(dataset, _)| pool_of(dataset) == pool) {
                continue;
            }
            if snapshot_guid.is_none() {
                if is_job_snapshot(candidate, job) {
                    uncertain = Some(IDENTITY_UNKNOWN);
                }
                continue;
            }
            if snapshot_guid.as_deref() != Some(id) || createtxg.as_deref().is_some_and(|expected| expected != txg) {
                continue;
            }
            if createtxg.is_none() {
                uncertain = Some(IDENTITY_UNKNOWN);
                continue;
            }
            match local_job_property(candidate, job, &run)? {
                Some(true) if is_job_snapshot(candidate, job) && candidate != snapshot => {
                    found = Some(Item::Zfs {
                        snapshot: candidate.into(),
                        snapshot_guid: snapshot_guid.clone(),
                        pool_guid: pool_guid.clone(),
                        createtxg: createtxg.clone(),
                    });
                    break;
                }
                Some(true) | None => uncertain = Some(SNAPSHOT_MOVED),
                Some(false) => uncertain = Some(IDENTITY_UNKNOWN),
            }
        }
        if let Some(pending) = unchanged_pool()? {
            return Ok(pending);
        }
        if let Some(candidate) = found {
            return Ok(Removal::Relocated(vec![candidate]));
        }
        if let Some(reason) = uncertain {
            return Ok(Removal::Pending(reason));
        }
    }
    Ok(Removal::Absent)
}

fn parse_identity(line: &str) -> Result<(&str, &str, &str), String> {
    let (name, values) = line.split_once('\t').ok_or("unexpected ZFS snapshot list")?;
    let (id, txg) = values.split_once('\t').ok_or("unexpected ZFS snapshot identity")?;
    Ok((name, guid(id)?, guid(txg)?))
}

fn lookup_identity(
    snapshot: &str,
    run: impl Fn(&str, &[&str]) -> Result<String, String>,
) -> Result<Option<(String, String)>, String> {
    let args = ["list", "-H", "-p", "-t", "snapshot", "-o", "name,guid,createtxg", snapshot];
    let Some(output) = query_snapshot(snapshot, &args, run)? else {
        return Ok(None);
    };
    let (name, id, txg) = parse_identity(output.strip_suffix('\n').unwrap_or(&output))?;
    if name != snapshot {
        return Err("ZFS returned a different snapshot".into());
    }
    Ok(Some((id.into(), txg.into())))
}

fn query_snapshot(
    snapshot: &str,
    args: &[&str],
    run: impl Fn(&str, &[&str]) -> Result<String, String>,
) -> Result<Option<String>, String> {
    match run("zfs", args) {
        Ok(output) => Ok(Some(output)),
        Err(error) if error.ends_with(&format!("cannot open '{snapshot}': dataset does not exist")) => Ok(None),
        Err(error) => Err(error),
    }
}

fn local_job_property(
    snapshot: &str,
    job: &str,
    run: impl Fn(&str, &[&str]) -> Result<String, String>,
) -> Result<Option<bool>, String> {
    let args = ["get", "-H", "-p", "-o", "value,source", ZFS_JOB_PROPERTY, snapshot];
    Ok(query_snapshot(snapshot, &args, run)?
        .map(|output| output.strip_suffix('\n').unwrap_or(&output).split_once('\t') == Some((job, "local"))))
}

fn guid(value: &str) -> Result<&str, String> {
    value.parse::<u64>().map(|_| value).map_err(|_| "unexpected ZFS GUID".into())
}

fn guid_rows(output: &str) -> impl Iterator<Item = Result<(&str, &str), String>> {
    output.split_terminator('\n').map(|line| {
        let (name, value) = line.split_once('\t').ok_or("unexpected ZFS name and GUID list")?;
        Ok((name, guid(value)?))
    })
}

fn imported_pool(
    pool: &str,
    pool_guid: Option<&str>,
    run: impl Fn(&str, &[&str]) -> Result<String, String>,
) -> Result<Option<String>, String> {
    if let Some(expected) = pool_guid {
        let output = run("zpool", &["list", "-H", "-p", "-o", "name,guid"])?;
        for row in guid_rows(&output) {
            let (name, guid) = row?;
            if guid == expected {
                return Ok(Some(name.into()));
            }
        }
        return Ok(None);
    }
    match run("zpool", &["list", "-H", "-o", "name", pool]) {
        Ok(output) if output.strip_suffix('\n').unwrap_or(&output) == pool => Ok(Some(pool.into())),
        Ok(_) => Err("unexpected ZFS pool list".into()),
        Err(error) if error.ends_with(&format!("cannot open '{pool}': no such pool")) => Ok(None),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::journal::{Journal, JournalStore, Remover, clean_items};
    use std::cell::RefCell;
    use std::collections::VecDeque;
    use std::time::Duration;

    const JOB: &str = "0123456789abcdef";
    const ORIGINAL: &str = "tank/home@futo-backups-0123456789abcdef";
    const RENAMED: &str = "tank/my photos/child@futo-backups-0123456789abcdef";
    const REPLICA: &str = "tank/copy@futo-backups-0123456789abcdef";
    const NEW_POOL: &str = "renamed /home@futo-backups-0123456789abcdef";

    type ToolCall<'a> = (&'a str, Vec<&'a str>, Result<String, String>);

    struct FakeTools<'a> {
        calls: RefCell<VecDeque<ToolCall<'a>>>,
        before_destroy: &'a dyn Fn(&str),
    }

    impl<'a> FakeTools<'a> {
        fn new(calls: impl Into<VecDeque<ToolCall<'a>>>) -> Self {
            Self { calls: RefCell::new(calls.into()), before_destroy: &|_| panic!("unexpected destroy") }
        }

        fn run(&self, program: &str, args: &[&str]) -> Result<String, String> {
            let (expected_program, expected_args, result) =
                self.calls.borrow_mut().pop_front().expect("unexpected tool call");
            assert_eq!((program, args), (expected_program, expected_args.as_slice()));
            if let ["destroy", target] = args {
                (self.before_destroy)(target);
            }
            result
        }

        fn assert_finished(&self) {
            assert!(self.calls.borrow().is_empty(), "unused calls: {:?}", self.calls.borrow());
        }
    }

    impl Remover for FakeTools<'_> {
        fn remove(&self, job: &str, item: &Item) -> Result<Removal, String> {
            remove_with(item, job, |program, args| self.run(program, args))
        }
    }

    fn zfs_item(snapshot: &str) -> Item {
        Item::Zfs {
            snapshot: snapshot.into(),
            snapshot_guid: Some("123".into()),
            pool_guid: Some("456".into()),
            createtxg: Some("50".into()),
        }
    }

    fn pools(output: &str) -> ToolCall<'_> {
        ("zpool", vec!["list", "-H", "-p", "-o", "name,guid"], Ok(output.into()))
    }

    fn lookup<'a>(snapshot: &'a str, value: Option<&str>) -> ToolCall<'a> {
        let result = value.map_or_else(
            || Err(format!("zfs: cannot open '{snapshot}': dataset does not exist")),
            |guid| Ok(format!("{snapshot}\t{guid}\t50\n")),
        );
        ("zfs", vec!["list", "-H", "-p", "-t", "snapshot", "-o", "name,guid,createtxg", snapshot], result)
    }

    fn scan<'a>(pool: &'a str, output: &str) -> ToolCall<'a> {
        ("zfs", vec!["list", "-H", "-p", "-t", "snapshot", "-o", "name,guid,createtxg", "-r", pool], Ok(output.into()))
    }

    fn property<'a>(snapshot: &'a str, source: &str) -> ToolCall<'a> {
        (
            "zfs",
            vec!["get", "-H", "-p", "-o", "value,source", ZFS_JOB_PROPERTY, snapshot],
            Ok(format!("{JOB}\t{source}\n")),
        )
    }

    #[derive(Default)]
    struct TestJournal(RefCell<Journal>);

    impl JournalSink for TestJournal {
        fn record(&self, job: &str, item: Item) -> std::io::Result<()> {
            self.0.borrow_mut().add(job, Some(1000), item);
            Ok(())
        }

        fn replace(&self, job: &str, intent: &Item, item: Item) -> std::io::Result<()> {
            let mut journal = self.0.borrow_mut();
            assert!(journal.items(job).contains(intent));
            journal.remove(job, intent);
            journal.add(job, Some(1000), item);
            Ok(())
        }
    }

    fn intent(snapshot: &str) -> Item {
        Item::Zfs { snapshot: snapshot.into(), snapshot_guid: None, pool_guid: Some("456".into()), createtxg: None }
    }

    #[test]
    fn writes_pool_ids_before_creation_and_saves_each_snapshot_identity_even_if_another_lookup_fails() {
        let argument = format!("{ZFS_JOB_PROPERTY}={JOB}");
        let runner = FakeTools::new([
            ("zpool", vec!["get", "-H", "-p", "-o", "value", "guid", "tank"], Ok("456\n".into())),
            ("zfs", vec!["snapshot", "-o", &argument, ORIGINAL, RENAMED], Ok(String::new())),
            lookup(ORIGINAL, None),
            lookup(RENAMED, Some("123")),
            property(RENAMED, "local"),
        ]);
        let journal = TestJournal::default();
        let result = snapshot_with(&[ORIGINAL.into(), RENAMED.into()], JOB, &journal, |program, args| {
            if args[0] == "snapshot" {
                assert_eq!(journal.0.borrow().items(JOB), [intent(ORIGINAL), intent(RENAMED)]);
            }
            runner.run(program, args)
        });

        assert!(result.is_err());
        assert_eq!(journal.0.borrow().items(JOB), [intent(ORIGINAL), zfs_item(RENAMED)]);
        runner.assert_finished();
    }

    #[test]
    fn records_a_batch_only_with_matching_creation_transactions() {
        for txg in ["50", "51"] {
            let argument = format!("{ZFS_JOB_PROPERTY}={JOB}");
            let runner = FakeTools::new([
                ("zpool", vec!["get", "-H", "-p", "-o", "value", "guid", "tank"], Ok("456\n".into())),
                ("zfs", vec!["snapshot", "-o", &argument, ORIGINAL, RENAMED], Ok(String::new())),
                lookup(ORIGINAL, Some("123")),
                property(ORIGINAL, "local"),
                (
                    "zfs",
                    vec!["list", "-H", "-p", "-t", "snapshot", "-o", "name,guid,createtxg", RENAMED],
                    Ok(format!("{RENAMED}\t987\t{txg}\n")),
                ),
                property(RENAMED, "local"),
            ]);
            let journal = TestJournal::default();
            let result = snapshot_with(&[ORIGINAL.into(), RENAMED.into()], JOB, &journal, |program, args| {
                runner.run(program, args)
            });
            let items = journal.0.borrow().items(JOB);
            assert!(items.contains(&zfs_item(ORIGINAL)));
            assert_eq!(items.len(), 2);
            if txg == "50" {
                result.unwrap();
                assert!(items.contains(&Item::Zfs {
                    snapshot: RENAMED.into(),
                    snapshot_guid: Some("987".into()),
                    pool_guid: Some("456".into()),
                    createtxg: Some(txg.into()),
                }));
            } else {
                assert!(result.is_err());
                assert!(items.contains(&intent(RENAMED)));
            }
            runner.assert_finished();
        }
    }

    #[test]
    fn a_guid_without_a_creation_transaction_cannot_distinguish_a_replica() {
        let item: Item = serde_json::from_str(&format!(
            r#"{{"kind":"zfs","snapshot":"{ORIGINAL}","pool_guid":"456","snapshot_guid":"123"}}"#
        ))
        .unwrap();
        let runner = FakeTools::new([
            pools("tank\t456\n"),
            pools("tank\t456\n"),
            scan("tank", &format!("{ORIGINAL}\t123\t50\n")),
            pools("tank\t456\n"),
        ]);
        assert_eq!(runner.remove(JOB, &item), Ok(Removal::Pending(IDENTITY_UNKNOWN)));
        runner.assert_finished();
    }

    #[test]
    fn a_rename_before_the_identity_read_keeps_the_intent_without_adopting_a_candidate() {
        let runner = FakeTools::new([
            pools("tank\t456\n"),
            pools("tank\t456\n"),
            scan("tank", &format!("{RENAMED}\t123\t50\n")),
            pools("tank\t456\n"),
        ]);
        assert_eq!(runner.remove(JOB, &intent(ORIGINAL)), Ok(Removal::Pending(IDENTITY_UNKNOWN)));
        runner.assert_finished();
    }

    #[test]
    fn a_failed_creation_with_no_matching_snapshots_can_be_forgotten_after_two_scans() {
        let runner = FakeTools::new([
            pools("tank\t456\n"),
            pools("tank\t456\n"),
            scan("tank", ""),
            pools("tank\t456\n"),
            scan("tank", ""),
            pools("tank\t456\n"),
        ]);
        assert_eq!(runner.remove(JOB, &intent(ORIGINAL)), Ok(Removal::Absent));
        runner.assert_finished();
    }

    #[test]
    fn a_snapshot_with_a_changed_job_property_stays_in_the_journal_even_after_a_rename() {
        for renamed in [false, true] {
            let mut calls = vec![pools("tank\t456\n")];
            if renamed {
                calls.extend([
                    lookup(ORIGINAL, None),
                    pools("tank\t456\n"),
                    scan("tank", &format!("{RENAMED}\t123\t50\n")),
                    property(RENAMED, "inherited from tank"),
                    pools("tank\t456\n"),
                ]);
            } else {
                calls.extend([lookup(ORIGINAL, Some("123")), property(ORIGINAL, "-")]);
            }
            let runner = FakeTools::new(calls);
            let cleaned =
                clean_items(JOB, &[zfs_item(ORIGINAL)], &runner, |_, _| panic!("must keep the journal entry"));
            assert_eq!(cleaned.pending[0].path, ORIGINAL);
            runner.assert_finished();
        }
    }

    #[test]
    fn a_copy_at_the_original_path_is_skipped_even_with_the_same_guid() {
        let runner = FakeTools::new([
            pools("tank\t456\n"),
            (
                "zfs",
                vec!["list", "-H", "-p", "-t", "snapshot", "-o", "name,guid,createtxg", ORIGINAL],
                Ok(format!("{ORIGINAL}\t123\t51\n")),
            ),
            pools("tank\t456\n"),
            scan("tank", &format!("{ORIGINAL}\t123\t51\n{RENAMED}\t123\t50\n")),
            property(RENAMED, "local"),
            pools("tank\t456\n"),
        ]);
        assert_eq!(runner.remove(JOB, &zfs_item(ORIGINAL)), Ok(Removal::Relocated(vec![zfs_item(RENAMED)])));
        runner.assert_finished();
    }

    #[test]
    fn leaves_a_snapshot_on_an_unimported_pool_in_the_journal_even_if_the_name_is_reused() {
        let item = zfs_item(ORIGINAL);
        let mut journal = Journal::default();
        journal.add(JOB, Some(1000), item.clone());
        let runner = FakeTools::new([pools("tank\t987\n")]);

        let cleaned = clean_items(JOB, &journal.items(JOB), &runner, |_, _| panic!("journal must stay unchanged"));

        assert_eq!(journal.items(JOB), [item]);
        assert_eq!(cleaned.removed, 0);
        assert!(cleaned.problems.is_empty());
        assert_eq!(cleaned.pending[0].path, ORIGINAL);
        assert_eq!(cleaned.pending[0].reason, POOL_NOT_IMPORTED);
        runner.assert_finished();
    }

    #[test]
    fn a_second_scan_finds_the_renamed_snapshot_and_journals_it_before_destroy() {
        let directory = std::env::temp_dir().join(format!("futo-helper-zfs-rename-{}", std::process::id()));
        std::fs::create_dir(&directory).unwrap();
        let store = JournalStore::open(&directory, Duration::ZERO).unwrap().unwrap();
        let mut journal = Journal::default();
        journal.add(JOB, Some(1000), zfs_item(ORIGINAL));
        store.save(&journal).unwrap();
        let check_journal = |snapshot: &str| {
            let saved = store.load().unwrap();
            assert_eq!(saved.items(JOB), [zfs_item(snapshot)]);
            assert_eq!(saved.jobs[0].uid, Some(1000));
        };
        let runner = FakeTools {
            before_destroy: &check_journal,
            ..FakeTools::new([
                pools("tank\t456\n"),
                lookup(ORIGINAL, Some("777")),
                pools("tank\t456\n"),
                scan("tank", &format!("{ORIGINAL}\t777\t53\n{REPLICA}\t123\t54\n")),
                pools("tank\t456\n"),
                scan("tank", &format!("tank/planted@manual\t888\t56\n{REPLICA}\t123\t54\n{RENAMED}\t123\t50\n")),
                property(RENAMED, "local"),
                pools("tank\t456\n"),
                pools("tank\t456\n"),
                lookup(RENAMED, Some("123")),
                property(RENAMED, "local"),
                pools("tank\t456\n"),
                ("zfs", vec!["destroy", RENAMED], Ok(String::new())),
            ])
        };

        let cleaned = clean_items(JOB, &journal.items(JOB), &runner, |item, replacements| {
            store.replace(&mut journal, JOB, item, replacements)
        });
        assert_eq!(cleaned.removed, 1);
        assert!(cleaned.pending.is_empty());
        assert!(store.load().unwrap().jobs.is_empty());
        runner.assert_finished();
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_pool_with_a_new_name_is_resolved_by_guid() {
        let runner = FakeTools::new([
            pools("tank\t987\nrenamed \t456\n"),
            pools("tank\t987\nrenamed \t456\n"),
            scan("renamed ", &format!("{NEW_POOL}\t123\t50\n")),
            property(NEW_POOL, "local"),
            pools("renamed \t456\n"),
        ]);
        assert_eq!(runner.remove(JOB, &zfs_item(ORIGINAL)), Ok(Removal::Relocated(vec![zfs_item(NEW_POOL)])));
        runner.assert_finished();
    }

    #[test]
    fn absent_requires_two_scans_bracketed_by_checks_of_the_same_pool() {
        let output = format!("{RENAMED}\t666\t55\n{REPLICA}\t123\t54\n");
        let runner = FakeTools::new([
            pools("tank\t456\n"),
            lookup(ORIGINAL, None),
            pools("tank\t456\n"),
            scan("tank", &output),
            pools("tank\t456\n"),
            scan("tank", &output),
            pools("tank\t456\n"),
        ]);

        assert_eq!(runner.remove(JOB, &zfs_item(ORIGINAL)), Ok(Removal::Absent));
        runner.assert_finished();
    }

    #[test]
    fn a_pool_exported_during_either_scan_remains_pending() {
        for after_second_scan in [false, true] {
            let mut calls = vec![pools("tank\t456\n"), lookup(ORIGINAL, None), pools("tank\t456\n"), scan("tank", "")];
            if after_second_scan {
                calls.extend([pools("tank\t456\n"), scan("tank", "")]);
            }
            calls.push(pools("tank\t987\n"));
            let runner = FakeTools::new(calls);

            assert_eq!(runner.remove(JOB, &zfs_item(ORIGINAL)), Ok(Removal::Pending(POOL_NOT_IMPORTED)));
            runner.assert_finished();
        }
    }

    #[test]
    fn a_legacy_entry_does_not_scan_for_renames_and_preserves_pool_name_spaces() {
        let item: Item =
            serde_json::from_str(r#"{"kind":"zfs","snapshot":"tank /home@futo-backups-0123456789abcdef"}"#).unwrap();
        let snapshot = item.path(JOB);
        let pool = || ("zpool", vec!["list", "-H", "-o", "name", "tank "], Ok("tank \n".into()));
        let runner = FakeTools::new([
            pool(),
            (
                "zfs",
                vec!["get", "-H", "-p", "-o", "value,source", ZFS_JOB_PROPERTY, &snapshot],
                Err(format!("zfs: cannot open '{snapshot}': dataset does not exist")),
            ),
            pool(),
        ]);

        assert_eq!(runner.remove(JOB, &item), Ok(Removal::Absent));
        runner.assert_finished();
    }

    #[test]
    fn a_legacy_snapshot_cannot_be_destroyed_using_an_inherited_job_property() {
        let item: Item = serde_json::from_str(&format!(r#"{{"kind":"zfs","snapshot":"{ORIGINAL}"}}"#)).unwrap();
        let runner = FakeTools::new([
            ("zpool", vec!["list", "-H", "-o", "name", "tank"], Ok("tank\n".into())),
            property(ORIGINAL, "inherited from tank/home"),
        ]);
        assert!(runner.remove(JOB, &item).is_err());
        runner.assert_finished();
    }

    #[test]
    fn a_failed_pool_check_does_not_mask_the_destroy_error() {
        let runner = FakeTools {
            before_destroy: &|_| {},
            ..FakeTools::new([
                pools("tank\t456\n"),
                lookup(ORIGINAL, Some("123")),
                property(ORIGINAL, "local"),
                pools("tank\t456\n"),
                ("zfs", vec!["destroy", ORIGINAL], Err("snapshot has a hold".into())),
                ("zpool", vec!["list", "-H", "-p", "-o", "name,guid"], Err("pool check failed".into())),
            ])
        };
        assert_eq!(runner.remove(JOB, &zfs_item(ORIGINAL)), Err("snapshot has a hold".into()));
        runner.assert_finished();
    }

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
