mod common;

use std::cell::RefCell;
use std::collections::HashMap;
use std::os::fd::AsFd;
use std::path::{Path, PathBuf};
use std::time::Duration;

use common::*;
use futo_backups_helper::constants::ZFS_JOB_PROPERTY;
use futo_backups_helper::journal::{Cleaned, Item, Journal, JournalStore, clean_items, new_job_id};
use futo_backups_helper::model::{Method, Reason, Source};
use futo_backups_helper::plan::Row;
use futo_backups_helper::snapshot::{self, HostRemover, JournalSink};
use futo_backups_helper::{btrfs, reaper, sys, tool, zfs};

fn row<'a>(rows: &'a [Row], path: &Path) -> &'a Row {
    rows.iter().find(|row| row.path == path).unwrap_or_else(|| panic!("no row for {}: {rows:#?}", path.display()))
}

fn snapshot_count(top: &Path) -> usize {
    sh(&format!("btrfs subvolume list -o '{}/@futo-backups-snapshots' 2>/dev/null || true", top.display()))
        .lines()
        .count()
}

#[test]
fn btrfs_namespace_shows_the_snapshot() {
    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("btrfs-ns");
    let (device, top) = scratch.btrfs("fs");
    let t = top.display();
    sh(&format!(
        "btrfs -q subvolume create {t}/@home && mkdir {t}/@home/alice && \
         btrfs -q subvolume create {t}/@home/alice/nested && btrfs -q subvolume create {t}/@home/alice/nested/deep"
    ));
    let home = scratch.path("home");
    scratch.mount("-o subvol=@home", &device, &home);
    let alice = home.join("alice");
    let ext_device = scratch.loop_device("ext", "64M");
    sh(&format!("mkfs.ext4 -q {ext_device}"));
    scratch.mount("", &ext_device, &alice.join("ext"));
    scratch.mount("-t tmpfs", "tmpfs", &alice.join("tmp"));
    write(&alice.join("file"), "before");
    write(&alice.join("nested/file"), "nested-before");
    write(&alice.join("nested/deep/file"), "deep-before");
    write(&alice.join("ext/file"), "ext-before");
    write(&alice.join("tmp/file"), "tmp");
    write(&alice.join("secret"), "secret");
    let a = alice.display();
    sh(&format!("chown -R {NOBODY}:{NOBODY} {a} && chown 0:0 {a}/secret && chmod 600 {a}/secret"));

    let runtime = scratch.path("run");
    let out = scratch.out_dir(
        "out",
        &format!(
            "f={a}\n\
             echo \"uid=$(id -u)\"\necho \"gid=$(id -g)\"\necho \"groups=$(id -G)\"\n\
             echo \"file=$(cat $f/file)\"\necho \"nested=$(cat $f/nested/file)\"\necho \"deep=$(cat $f/nested/deep/file)\"\n\
             echo \"ext=$(cat $f/ext/file)\"\n\
             if [ -d $f/tmp ] && [ -r $f/tmp ] && [ -x $f/tmp ] && entries=$(ls -A $f/tmp); \
             then echo \"tmp=$(printf %s \"$entries\" | wc -c)\"; else echo tmp=unreadable; fi\n\
             if cat $f/secret >/dev/null 2>&1; then echo secret=readable; else echo secret=denied; fi\n\
             if touch $f/new 2>/dev/null; then echo folder=writable; else echo folder=readonly; fi\n\
             if [ -e $f/newfile ]; then echo newfile=present; else echo newfile=absent; fi\n\
             if echo x > \"$(dirname \"$0\")/written\"; then echo out=writable; else echo out=readonly; fi\n\
             echo \"nnp=$(awk '/^NoNewPrivs/ {{print $2}}' /proc/self/status)\"\n\
             echo \"capeff=$(awk '/^CapEff/ {{print $2}}' /proc/self/status)\"\n\
             echo \"features=$RESTIC_FEATURES\"\n\
             echo \"snapshot_binds=$(grep -c '@futo-backups-snapshots' /proc/self/mountinfo)\"\n\
             echo \"staging=$(grep -c ' {runtime}/' /proc/self/mountinfo)\"\n",
            runtime = runtime.display()
        ),
    );
    let engine = scratch.engine(&scratch.fake_restic());

    let probe = engine.probe(&[open_path(&alice)], Some(nobody()));
    assert_eq!(probe[0].method, Method::Btrfs);
    assert_eq!(probe[0].source, Source::Snapshot);
    assert_eq!(row(&probe, &alice.join("tmp")).source, Source::Skipped);

    let mut job = Running::start(&engine, request(&[&alice], &[&out], &out, fake_args(&out), HashMap::new()));
    assert_eq!(row(&job.rows, &alice).source, Source::Snapshot);
    assert_eq!(row(&job.rows, &alice.join("nested")).source, Source::Snapshot);
    assert_eq!(row(&job.rows, &alice.join("nested/deep")).source, Source::Snapshot);
    assert_eq!(row(&job.rows, &alice.join("ext")).source, Source::Live);
    assert_eq!(row(&job.rows, &alice.join("tmp")).source, Source::Skipped);
    assert!(snapshot_count(&top) >= 3);

    write(&alice.join("file"), "after");
    write(&alice.join("nested/file"), "nested-after");
    write(&alice.join("nested/deep/file"), "deep-after");
    write(&alice.join("ext/file"), "ext-after");
    write(&alice.join("newfile"), "new");
    write(&out.join("go"), "");
    assert!(job.wait().success());

    let report = report(&out);
    let expected = [
        ("uid", "65534"),
        ("gid", "65534"),
        ("groups", "65534"),
        ("file", "before"),
        ("nested", "nested-before"),
        ("deep", "deep-before"),
        ("ext", "ext-after"),
        ("tmp", "0"),
        ("secret", "denied"),
        ("folder", "readonly"),
        ("newfile", "absent"),
        ("out", "writable"),
        ("nnp", "1"),
        ("capeff", "0000000000000000"),
        ("features", "device-id-for-hardlinks"),
        ("staging", "0"),
    ];
    for (key, value) in expected {
        assert_eq!(report.get(key).map(String::as_str), Some(value), "{key} in {report:#?}");
    }
    assert_ne!(report.get("snapshot_binds").map(String::as_str), Some("0"));

    let cleaned = job.finish();
    assert!(cleaned.problems.is_empty(), "{:?}", cleaned.problems);
    assert_eq!(cleaned.removed, 3);
    assert_eq!(snapshot_count(&top), 0);
    assert!(sh(&format!("ls -A {t}/@futo-backups-snapshots")).trim().is_empty());
}

#[test]
fn btrfs_snapshot_binds_keep_the_live_exec_policy() {
    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("btrfs-exec");
    let (device, top) = scratch.btrfs("fs");
    sh(&format!("btrfs -q subvolume create {t}/@home && mkdir {t}/@home/alice", t = top.display()));
    let home = scratch.path("home");
    scratch.mount("-o subvol=@home", &device, &home);
    let locked = scratch.path("locked");
    scratch.mount("-o subvol=@home,noexec", &device, &locked);
    let alice = home.join("alice");
    let restic = scratch.fake_restic_at(&alice.join("bin/restic"));
    write(&alice.join("bin/tool"), "#!/bin/sh\necho ran\n");
    let a = alice.display();
    sh(&format!("chmod 0755 {a}/bin/tool && chown -R {NOBODY}:{NOBODY} {a}"));
    let engine = scratch.engine(&restic);

    for (folder, exec, noexec) in [(alice.clone(), "ran", "0"), (locked.join("alice"), "denied", "1")] {
        let f = folder.display();
        let out = scratch.out_dir(
            &format!("out-{noexec}"),
            &format!(
                "f={f}\n\
                 if out=$($f/bin/tool 2>/dev/null); then echo \"exec=$out\"; else echo exec=denied; fi\n\
                 echo \"noexec=$(awk -v p=\"$f\" '$5==p && $6 ~ /noexec/' /proc/self/mountinfo | wc -l)\"\n"
            ),
        );
        let mut job = Running::start(&engine, request(&[&folder], &[&out], &out, fake_args(&out), HashMap::new()));
        assert_eq!(row(&job.rows, &folder).source, Source::Snapshot, "{:#?}", job.rows);
        write(&out.join("go"), "");
        assert!(job.wait().success());
        let report = report(&out);
        assert_eq!(report.get("exec").map(String::as_str), Some(exec), "{f}: {report:#?}");
        assert_eq!(report.get("noexec").map(String::as_str), Some(noexec), "{f}: {report:#?}");
        let cleaned = job.finish();
        assert!(cleaned.problems.is_empty(), "{:?}", cleaned.problems);
        assert_eq!(snapshot_count(&top), 0);
    }
}

#[test]
fn btrfs_quota_groups_fall_back_to_live() {
    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("btrfs-qgroups");
    let (_, top) = scratch.btrfs("fs");
    let folder = top.join("data");
    sh(&format!(
        "btrfs quota enable '{}' && mkdir '{}' && chown {NOBODY} '{}'",
        top.display(),
        folder.display(),
        folder.display()
    ));
    let out = scratch.out_dir("out", "echo done=1\n");
    write(&out.join("go"), "");
    let engine = scratch.engine(&scratch.fake_restic());

    let probe = engine.probe(&[open_path(&folder)], Some(nobody()));
    assert_eq!(probe[0].problem.as_ref().map(|problem| problem.reason), Some(Reason::Qgroups));

    let mut job = Running::start(&engine, request(&[&folder], &[&out], &out, fake_args(&out), HashMap::new()));
    assert_eq!(job.rows[0].source, Source::Live);
    assert_eq!(job.rows[0].problem.as_ref().map(|problem| problem.reason), Some(Reason::Qgroups));
    assert!(job.wait().success());
    assert_eq!(report(&out).get("done").map(String::as_str), Some("1"));
    assert_eq!(job.finish().removed, 0);
}

#[test]
fn btrfs_swapfile_subvolumes_fall_back_to_live() {
    if !privileged() || !enabled("FUTO_HELPER_SWAP_TESTS") {
        return;
    }
    let mut scratch = Scratch::new("btrfs-swap");
    let (_, top) = scratch.btrfs("fs");
    let swap = top.join("@swap");
    let s = swap.display();
    sh(&format!(
        "btrfs -q subvolume create {s} && btrfs filesystem mkswapfile --size 32m {s}/swapfile && swapon {s}/swapfile"
    ));
    scratch.on_drop(format!("swapoff {s}/swapfile"));

    let top_fd = sys::open_dir_read(None, &top, 0).unwrap();
    let swap_fd = sys::open_dir_read(None, &swap, 0).unwrap();
    let error = btrfs::create_snapshot(top_fd.as_fd(), "probe", swap_fd.as_fd()).unwrap_err();
    assert_eq!(error.raw_os_error(), Some(libc::ETXTBSY));

    let out = scratch.out_dir("out", "echo done=1\n");
    write(&out.join("go"), "");
    let engine = scratch.engine(&scratch.fake_restic());
    let probe = engine.probe(&[open_path(&swap)], Some(nobody()));
    assert_eq!(probe[0].problem.as_ref().map(|problem| problem.reason), Some(Reason::Swapfile));
    let mut job = Running::start(&engine, request(&[&swap], &[&out], &out, fake_args(&out), HashMap::new()));
    assert_eq!(job.rows[0].source, Source::Live);
    assert!(job.wait().success());
    job.finish();
}

#[test]
fn orphans_of_the_backup_are_killed_before_cleanup() {
    if !privileged() {
        return;
    }
    reaper::become_subreaper().unwrap();
    let mut scratch = Scratch::new("btrfs-orphans");
    let (_, top) = scratch.btrfs("fs");
    let folder = top.join("data");
    sh(&format!("mkdir '{}' && chown {NOBODY} '{}'", folder.display(), folder.display()));
    let out = scratch.out_dir(
        "out",
        "setsid sh -c 'echo $$ > \"$1\"; exec sleep 3131' sh \"${0%/*}/orphan\" &\n\
         while [ ! -e \"${0%/*}/exit\" ]; do sleep 0.1; done\n",
    );
    write(&out.join("go"), "");
    let engine = scratch.engine(&scratch.fake_restic());

    let mut job = Running::start(&engine, request(&[&folder], &[&out], &out, fake_args(&out), HashMap::new()));
    let orphan = orphan_pid(&out);
    let pidfd = sys::pidfd_open(orphan).unwrap();
    assert_eq!(unsafe { libc::getpgid(orphan as libc::pid_t) }, orphan as libc::pid_t);
    write(&out.join("exit"), "");
    assert!(job.wait().success());
    let cleaned = job.finish();
    assert!(cleaned.problems.is_empty(), "{:?}", cleaned.problems);
    assert_eq!(cleaned.removed, 1);
    assert_eq!(sys::pidfd_send_signal(pidfd.as_fd(), 0).unwrap_err().raw_os_error(), Some(libc::ESRCH));
    assert_eq!(snapshot_count(&top), 0);
}

fn orphan_pid(out: &Path) -> u32 {
    let mut pid = None;
    wait_until("the child to report its pid", Duration::from_secs(10), || {
        pid = std::fs::read_to_string(out.join("orphan")).ok().and_then(|text| text.trim().parse().ok());
        pid.is_some()
    });
    pid.unwrap()
}

#[test]
fn wind_down_kills_a_term_ignoring_orphan_and_leaves_a_same_uid_job_running() {
    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("btrfs-reap-job");
    let (_, top) = scratch.btrfs("fs");
    let folder = top.join("data");
    std::fs::create_dir(&folder).unwrap();
    let out = scratch.out_dir(
        "out",
        "sh -c 'trap \"\" TERM; echo $$ > \"$1\"; exec sleep 3131' sh \"${0%/*}/orphan\" &\n\
         while [ ! -e \"${0%/*}/exit\" ]; do sleep 0.1; done\n",
    );
    let other_out = scratch.out_dir("other", "echo done=1\n");
    let engine = scratch.engine(&scratch.fake_restic());
    let mut other =
        Running::start(&engine, request(&[&folder], &[&other_out], &other_out, fake_args(&other_out), HashMap::new()));
    let mut job = Running::start(&engine, request(&[&folder], &[&out], &out, fake_args(&out), HashMap::new()));
    write(&out.join("go"), "");

    let orphan = orphan_pid(&out);
    let pidfd = sys::pidfd_open(orphan).unwrap();
    assert_eq!(unsafe { libc::getpgid(orphan as libc::pid_t) }, job.pgid() as libc::pid_t);
    sys::pidfd_send_signal(pidfd.as_fd(), libc::SIGTERM).unwrap();
    write(&out.join("exit"), "");

    assert!(job.wait().success());
    let cleaned = job.finish();
    assert!(cleaned.problems.is_empty(), "{:?}", cleaned.problems);
    assert_eq!(cleaned.removed, 1);
    assert_eq!(sys::pidfd_send_signal(pidfd.as_fd(), 0).unwrap_err().raw_os_error(), Some(libc::ESRCH));
    assert_eq!(snapshot_count(&top), 1);
    sys::pidfd_send_signal(other.pidfd.as_fd(), 0).unwrap();

    write(&other_out.join("go"), "");
    assert!(other.wait().success());
    assert_eq!(other.finish().removed, 1);
    assert_eq!(snapshot_count(&top), 0);
}

#[test]
fn restic_reads_with_the_callers_permissions_and_keeps_tree_blobs_stable() {
    if !privileged() {
        return;
    }
    let source = restic_binary();
    assert!(source.exists(), "run `mise run restic:install` first: {} is missing", source.display());
    let mut scratch = Scratch::new("restic");
    let restic = scratch.path("restic");
    sh(&format!("install -m 0755 '{}' '{}'", source.display(), restic.display()));
    let (_, top) = scratch.btrfs("fs");
    let folder = top.join("@data");
    let f = folder.display();
    sh(&format!(
        "btrfs -q subvolume create {f} && mkdir -p {f}/docs/a {f}/docs/b && echo one > {f}/docs/a/one && \
         echo two > {f}/docs/b/two && head -c 1048576 /dev/urandom > {f}/blob && echo secret > {f}/secret && \
         chown -R {NOBODY}:{NOBODY} {f} && chown 0:0 {f}/secret && chmod 600 {f}/secret"
    ));
    let repo = scratch.dir("repo");
    let out = scratch.out_dir("out", "");
    sh(&format!(
        "RESTIC_PASSWORD=test {} init -q -r '{}' && chown -R {NOBODY}:{NOBODY} '{}'",
        restic.display(),
        repo.display(),
        repo.display()
    ));
    let env = HashMap::from([
        ("RESTIC_REPOSITORY".to_owned(), repo.display().to_string()),
        ("RESTIC_PASSWORD".to_owned(), "test".to_owned()),
        ("RESTIC_CACHE_DIR".to_owned(), out.join("cache").display().to_string()),
        ("TMPDIR".to_owned(), out.display().to_string()),
        ("HOME".to_owned(), out.display().to_string()),
    ]);
    let engine = scratch.engine(&restic);

    let mut summaries = Vec::new();
    for _ in 0..2 {
        let args = vec!["backup".into(), "--json".into(), folder.display().to_string()];
        let mut job = Running::start(&engine, request(&[&folder], &[&out, &repo], &out, args, env.clone()));
        assert_eq!(job.rows[0].source, Source::Snapshot);
        let status = job.wait();
        let stderr = std::fs::read_to_string(out.join("stderr")).unwrap();
        assert_eq!(status.code(), Some(3), "restic should fail to read only the secret: {stderr}");
        assert!(stderr.contains("secret"), "{stderr}");
        assert!(job.finish().problems.is_empty());
        let stdout = std::fs::read_to_string(out.join("stdout")).unwrap();
        let summary: serde_json::Value = stdout
            .lines()
            .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
            .find(|message| message["message_type"] == "summary")
            .unwrap_or_else(|| panic!("no summary in {stdout}"));
        summaries.push(summary);
    }
    assert!(summaries[0]["tree_blobs"].as_u64().unwrap() > 0);
    assert_eq!(summaries[1]["dirs_changed"], 0, "{}", summaries[1]);
    assert_eq!(summaries[1]["tree_blobs"], 0, "{}", summaries[1]);
    assert_eq!(summaries[1]["files_changed"], 0, "{}", summaries[1]);

    let listing = sh(&format!("RESTIC_PASSWORD=test {} -r '{}' ls latest", restic.display(), repo.display()));
    assert!(listing.lines().any(|line| line == format!("{f}/docs/a/one")), "{listing}");
    assert!(!listing.contains("secret"), "{listing}");
    assert_eq!(snapshot_count(&top), 0);
}

#[test]
fn lvm_thin_volumes_are_snapshotted() {
    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("lvm");
    let device = scratch.loop_device("pv", "768M");
    let vg = format!("futotest{}", std::process::id());
    sh(&format!("pvcreate -q {device} && vgcreate -q {vg} {device}"));
    scratch.on_drop(format!("vgremove -q -f -y {vg} && pvremove -q {device}"));
    sh(&format!(
        "lvcreate -q -L 320M -T {vg}/pool && lvcreate -q -V 128M -T {vg}/pool -n data && mkfs.ext4 -q /dev/{vg}/data && \
         lvcreate -q -V 320M -T {vg}/pool -n xdata && mkfs.xfs -q /dev/{vg}/xdata && \
         lvcreate -q -L 64M -n thick {vg} && mkfs.ext4 -q /dev/{vg}/thick && \
         lvcreate -q -L 64M -T {vg}/tiny && lvcreate -q -V 256M -T {vg}/tiny -n crowded && mkfs.ext4 -q /dev/{vg}/crowded"
    ));
    let data = scratch.path("data");
    let xdata = scratch.path("xdata");
    let thick = scratch.path("thick");
    let crowded = scratch.path("crowded");
    scratch.mount("", &format!("/dev/{vg}/data"), &data);
    scratch.mount("", &format!("/dev/{vg}/xdata"), &xdata);
    scratch.mount("", &format!("/dev/{vg}/thick"), &thick);
    scratch.mount("", &format!("/dev/{vg}/crowded"), &crowded);
    sh(&format!("head -c 52428800 /dev/zero > '{}/fill' && sync", crowded.display()));
    let alice = data.join("alice");
    std::fs::create_dir(&alice).unwrap();
    write(&alice.join("file"), "before");
    write(&xdata.join("file"), "x-before");
    sh(&format!("chown -R {NOBODY}:{NOBODY} '{}' '{}'", alice.display(), xdata.display()));

    let out = scratch.out_dir(
        "out",
        &format!("echo \"file=$(cat {}/file)\"\necho \"xfile=$(cat {}/file)\"\n", alice.display(), xdata.display()),
    );
    let engine = scratch.engine(&scratch.fake_restic());

    let probe =
        engine.probe(&[open_path(&alice), open_path(&xdata), open_path(&thick), open_path(&crowded)], Some(nobody()));
    assert_eq!(probe[0].method, Method::LvmThin);
    assert_eq!(probe[0].source, Source::Snapshot);
    assert_eq!(probe[1].method, Method::LvmThin);
    assert_eq!(probe[2].problem.as_ref().map(|problem| problem.reason), Some(Reason::NoSnapshots));
    assert_eq!(probe[3].problem.as_ref().map(|problem| problem.reason), Some(Reason::PoolFull), "{probe:#?}");

    let mut job = Running::start(&engine, request(&[&alice, &xdata], &[&out], &out, fake_args(&out), HashMap::new()));
    assert_eq!(job.rows[0].source, Source::Snapshot, "{:#?}", job.rows);
    assert_eq!(job.rows[1].source, Source::Snapshot, "{:#?}", job.rows);
    assert!(sh(&format!("lvs --noheadings -o lv_name {vg}")).contains("_futo_"));
    write(&alice.join("file"), "after");
    write(&xdata.join("file"), "x-after");
    write(&out.join("go"), "");
    assert!(job.wait().success());
    let report = report(&out);
    assert_eq!(report.get("file").map(String::as_str), Some("before"));
    assert_eq!(report.get("xfile").map(String::as_str), Some("x-before"));

    let cleaned = job.finish();
    assert!(cleaned.problems.is_empty(), "{:?}", cleaned.problems);
    assert_eq!(cleaned.removed, 2);
    assert!(!sh(&format!("lvs --noheadings -o lv_name {vg}")).contains("_futo_"));
}

fn zfs_tests_enabled() -> bool {
    let reason = if !enabled("FUTO_HELPER_ZFS_TESTS") {
        "set FUTO_HELPER_ZFS_TESTS=1 and run as root with OpenZFS installed"
    } else if unsafe { libc::geteuid() } != 0 {
        "the tests need root to create file-backed pools"
    } else {
        return true;
    };
    static SKIP: std::sync::Once = std::sync::Once::new();
    SKIP.call_once(|| {
        use std::io::Write;
        let message = format!("Skipping ZFS tests: {reason}\n");
        let _ = std::io::stderr().lock().write_all(message.as_bytes());
    });
    false
}

struct ZfsPool<'a> {
    scratch: &'a Scratch,
    name: String,
    image: PathBuf,
    imported: bool,
}

impl<'a> ZfsPool<'a> {
    fn new(scratch: &'a Scratch) -> Self {
        let id = new_job_id().unwrap();
        Self::create(scratch, format!("futotest{id}"), scratch.path("vdev.img"))
    }

    fn create(scratch: &'a Scratch, name: String, image: PathBuf) -> Self {
        std::fs::File::create(&image).unwrap().set_len(512 * 1024 * 1024).unwrap();
        tool::run(
            "zpool",
            &["create", "-o", "cachefile=none", "-O", "mountpoint=none", &name, image.to_str().unwrap()],
        )
        .unwrap();
        Self { scratch, name, image, imported: true }
    }

    fn export(&mut self) {
        tool::run("zpool", &["export", &self.name]).unwrap();
        self.imported = false;
    }

    fn import(&mut self, name: Option<&str>) {
        let mut args = vec!["import", "-N", "-o", "cachefile=none", "-d", self.image.to_str().unwrap(), &self.name];
        args.extend(name);
        tool::run("zpool", &args).unwrap();
        if let Some(name) = name {
            self.name = name.into();
        }
        self.imported = true;
    }
}

impl Drop for ZfsPool<'_> {
    fn drop(&mut self) {
        if self.imported
            && let Err(destroy_error) = tool::run("zpool", &["destroy", "-f", &self.name])
            && let Err(export_error) = tool::run("zpool", &["export", "-f", &self.name])
        {
            self.scratch.preserve.set(true);
            let message = format!(
                "could not dispose of test pool {} at {}: {destroy_error}; {export_error}",
                self.name,
                self.image.display()
            );
            if std::thread::panicking() {
                eprintln!("{message}");
            } else {
                panic!("{message}");
            }
        }
    }
}

struct ZfsJournal {
    store: JournalStore,
    journal: RefCell<Journal>,
    staging_root: PathBuf,
    job: String,
}

impl ZfsJournal {
    fn new(scratch: &Scratch, datasets: &[&str]) -> Self {
        let journal = Self {
            store: JournalStore::open(&scratch.dir("state"), Duration::ZERO).unwrap().unwrap(),
            journal: RefCell::default(),
            staging_root: scratch.dir("run"),
            job: new_job_id().unwrap(),
        };
        snapshot::create_zfs_snapshots(datasets.iter().copied(), &journal.job, &journal).unwrap();
        assert!(journal.items().iter().all(|item| matches!(
            item,
            Item::Zfs { snapshot_guid: Some(_), pool_guid: Some(_), createtxg: Some(_), .. }
        )));
        journal
    }

    fn items(&self) -> Vec<Item> {
        self.store.load().unwrap().items(&self.job)
    }

    fn clean(&self) -> Cleaned {
        let remover = HostRemover { staging_root: self.staging_root.clone() };
        clean_items(&self.job, &self.items(), &remover, |item, replacements| {
            self.store.replace(&mut self.journal.borrow_mut(), &self.job, item, replacements)
        })
    }

    fn assert_pending(&self, original: &[Item]) {
        let cleaned = self.clean();
        assert_eq!(cleaned.removed, 0);
        assert!(cleaned.problems.is_empty(), "{cleaned:?}");
        assert_eq!(cleaned.pending[0].reason, "ZFS pool is not imported");
        assert_eq!(self.items(), original);
    }

    fn assert_removed(&self) {
        let cleaned = self.clean();
        assert_eq!(cleaned.removed, 1, "{cleaned:?}");
        assert!(cleaned.pending.is_empty(), "{cleaned:?}");
        assert!(self.store.load().unwrap().jobs.is_empty());
    }
}

impl JournalSink for ZfsJournal {
    fn record(&self, job: &str, item: Item) -> std::io::Result<()> {
        let mut journal = self.journal.borrow_mut();
        journal.add(job, Some(NOBODY), item);
        self.store.save(&journal)
    }

    fn replace(&self, job: &str, item: &Item, replacement: Item) -> std::io::Result<()> {
        self.store.replace(&mut self.journal.borrow_mut(), job, item, &[replacement])
    }
}

#[test]
fn zfs_cleanup_keeps_an_exported_pool_entry_until_it_is_imported() {
    if !zfs_tests_enabled() {
        return;
    }
    let scratch = Scratch::new("zfs-export");
    let mut pool = ZfsPool::new(&scratch);
    let journal = ZfsJournal::new(&scratch, &[&pool.name]);
    let items = journal.items();

    pool.export();
    journal.assert_pending(&items);
    pool.import(None);
    journal.assert_removed();
}

#[test]
fn zfs_cleanup_removes_a_snapshot_after_renaming_a_nested_dataset() {
    if !zfs_tests_enabled() {
        return;
    }
    let scratch = Scratch::new("zfs-rename-dataset");
    let pool = ZfsPool::new(&scratch);
    let dataset = format!("{}/parent/child", pool.name);
    let renamed = format!("{}/parent/renamed", pool.name);
    tool::run("zfs", &["create", "-p", &dataset]).unwrap();
    let journal = ZfsJournal::new(&scratch, &[&dataset]);
    tool::run("zfs", &["rename", &dataset, &renamed]).unwrap();

    journal.assert_removed();
    assert!(tool::run("zfs", &["list", "-H", "-t", "snapshot", "-o", "name", "-r", &pool.name]).unwrap().is_empty());
}

#[test]
fn zfs_cleanup_records_and_removes_the_snapshot_under_a_new_pool_name() {
    if !zfs_tests_enabled() {
        return;
    }
    let scratch = Scratch::new("zfs-rename-pool");
    let mut pool = ZfsPool::new(&scratch);
    let journal = ZfsJournal::new(&scratch, &[&pool.name]);
    let new_name = format!("{}renamed", pool.name);

    pool.export();
    pool.import(Some(&new_name));
    let relocated = format!("{}@{}", pool.name, zfs::snapshot_name(&journal.job));
    tool::run("zfs", &["hold", "test", &relocated]).unwrap();
    let cleaned = journal.clean();
    assert_eq!(cleaned.removed, 0);
    assert_eq!(cleaned.pending[0].path, relocated);
    assert_eq!(journal.items()[0].path(&journal.job), relocated);
    assert_eq!(journal.store.load().unwrap().jobs[0].uid, Some(NOBODY));

    tool::run("zfs", &["release", "test", &relocated]).unwrap();
    journal.assert_removed();
}

#[test]
fn zfs_cleanup_does_not_adopt_a_received_replica() {
    check_replica(false);
}

#[test]
fn zfs_cleanup_does_not_adopt_a_replica_with_a_local_job_property() {
    check_replica(true);
}

fn check_replica(local_property: bool) {
    if !zfs_tests_enabled() {
        return;
    }
    let scratch = Scratch::new("zfs-replica");
    let pool = ZfsPool::new(&scratch);
    let dataset = format!("{}/original", pool.name);
    tool::run("zfs", &["create", &dataset]).unwrap();
    let journal = ZfsJournal::new(&scratch, &[&dataset]);
    let original = journal.items()[0].path(&journal.job);
    let copy = format!("{}/copy", pool.name);
    sh(&format!("zfs send -p {original} | zfs recv -u {copy}"));
    let replica = format!("{copy}@{}", zfs::snapshot_name(&journal.job));
    let snapshot_guid = |name: &str| tool::run("zfs", &["get", "-H", "-p", "-o", "value", "guid", name]).unwrap();
    assert_eq!(snapshot_guid(&replica), snapshot_guid(&original));
    assert_eq!(
        tool::run("zfs", &["get", "-H", "-p", "-o", "value,source", ZFS_JOB_PROPERTY, &replica]).unwrap(),
        format!("{}\treceived\n", journal.job)
    );
    if local_property {
        tool::run("zfs", &["set", &format!("{ZFS_JOB_PROPERTY}={}", journal.job), &replica]).unwrap();
        assert_eq!(
            tool::run("zfs", &["get", "-H", "-p", "-o", "value,source", ZFS_JOB_PROPERTY, &replica]).unwrap(),
            format!("{}\tlocal\n", journal.job)
        );
    }
    tool::run("zfs", &["rename", &dataset, &format!("{}/renamed", pool.name)]).unwrap();

    journal.assert_removed();
    assert_eq!(
        tool::run("zfs", &["list", "-H", "-t", "snapshot", "-o", "name", "-r", &pool.name]).unwrap(),
        format!("{replica}\n")
    );
}

#[test]
fn zfs_cleanup_keeps_an_entry_when_another_pool_uses_its_name() {
    if !zfs_tests_enabled() {
        return;
    }
    let scratch = Scratch::new("zfs-reused-name");
    let mut pool = ZfsPool::new(&scratch);
    let journal = ZfsJournal::new(&scratch, &[&pool.name]);
    let items = journal.items();

    pool.export();
    let other = ZfsPool::create(&scratch, pool.name.clone(), scratch.path("other.img"));
    journal.assert_pending(&items);
    drop(other);
    pool.import(None);
    journal.assert_removed();
}

#[test]
fn zfs_datasets_are_snapshotted_together() {
    if !zfs_tests_enabled() {
        return;
    }
    let scratch = Scratch::new("zfs");
    let test_pool = ZfsPool::new(&scratch);
    let pool = &test_pool.name;
    let home = scratch.path("home");
    sh(&format!(
        "zfs create -o mountpoint='{}' {pool}/home && zfs create {pool}/home/alice && zfs create {pool}/home/alice/photos",
        home.display()
    ));
    let alice = home.join("alice");
    write(&alice.join("file"), "before");
    write(&alice.join("photos/file"), "photo-before");
    sh(&format!("chown -R {NOBODY}:{NOBODY} '{}'", alice.display()));
    let a = alice.display();
    let out =
        scratch.out_dir("out", &format!("echo \"file=$(cat {a}/file)\"\necho \"photo=$(cat {a}/photos/file)\"\n"));
    let engine = scratch.engine(&scratch.fake_restic());

    let probe = engine.probe(&[open_path(&alice)], Some(nobody()));
    assert_eq!(probe[0].method, Method::Zfs);
    assert_eq!(row(&probe, &alice.join("photos")).source, Source::Snapshot);

    let mut job = Running::start(&engine, request(&[&alice], &[&out], &out, fake_args(&out), HashMap::new()));
    assert_eq!(job.rows[0].source, Source::Snapshot, "{:#?}", job.rows);
    assert_eq!(row(&job.rows, &alice.join("photos")).source, Source::Snapshot);
    let snapshots = sh(&format!("zfs list -H -t snapshot -o name,org.futo.backups:job -r {pool}"));
    assert_eq!(snapshots.lines().count(), 2, "{snapshots}");
    assert!(snapshots.lines().all(|line| line.ends_with(&job.id)), "{snapshots}");
    write(&alice.join("file"), "after");
    write(&alice.join("photos/file"), "photo-after");
    write(&out.join("go"), "");
    assert!(job.wait().success());
    let report = report(&out);
    assert_eq!(report.get("file").map(String::as_str), Some("before"));
    assert_eq!(report.get("photo").map(String::as_str), Some("photo-before"));

    let cleaned = job.finish();
    assert!(cleaned.problems.is_empty(), "{:?}", cleaned.problems);
    assert_eq!(cleaned.removed, 2);
    assert!(sh(&format!("zfs list -H -t snapshot -o name -r {pool}")).trim().is_empty());
}

#[test]
fn namespace_binds_detached_trees_over_live_paths() {
    check_namespace_binds("run");
}

#[test]
fn namespace_detaches_mask_source_under_snapshot_bind() {
    check_namespace_binds("live/run");
}

fn check_namespace_binds(runtime_dir: &str) {
    use futo_backups_helper::namespace::{self, Launch, Spec};
    use futo_backups_helper::plan::Outcome;
    use std::os::fd::AsRawFd;

    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("namespace");
    let live = scratch.dir("live");
    let frozen = scratch.path("frozen");
    let frozen_sub = scratch.path("frozen-sub");
    scratch.mount("-t tmpfs", "tmpfs", &frozen);
    scratch.mount("-t tmpfs", "tmpfs", &frozen_sub);
    std::fs::create_dir(live.join("sub")).unwrap();
    std::fs::create_dir(frozen.join("sub")).unwrap();
    std::fs::create_dir(frozen.join("shadow")).unwrap();
    write(&frozen.join("shadow/under-mount"), "shadowed");
    write(&frozen.join("notes"), "shadowed");
    write(&live.join("file"), "live");
    write(&frozen.join("file"), "frozen");
    write(&frozen_sub.join("file"), "frozen-sub");
    sh(&format!("chmod -R a+rX '{}' '{}' '{}'", live.display(), frozen.display(), frozen_sub.display()));
    sh(&format!("chown {NOBODY} '{}' && chmod 755 '{}'", frozen.display(), frozen.display()));
    let l = live.display();
    let out = scratch.out_dir(
        "out",
        &format!(
            "echo \"file=$(cat {l}/file)\"\necho \"sub=$(cat {l}/sub/file)\"\necho \"uid=$(id -u)\"\n\
             if [ -d {l}/shadow ] && [ -r {l}/shadow ] && [ -x {l}/shadow ] && entries=$(ls -A {l}/shadow); \
             then echo \"shadow=$(printf %s \"$entries\" | wc -c)\"; else echo shadow=unreadable; fi\n\
             if [ -f {l}/notes ] && [ -r {l}/notes ] && bytes=$(wc -c < {l}/notes); \
             then echo \"notes=$bytes\"; else echo notes=unreadable; fi\n\
             if touch {l}/x 2>/dev/null; then echo top=writable; else echo top=readonly; fi\n\
             if touch {frozen}/x 2>/dev/null; then echo frozen=writable; else echo frozen=readonly; fi\n\
             cat /proc/self/mountinfo > \"${{0%/*}}/mountinfo\"\n",
            frozen = frozen.display()
        ),
    );
    write(&out.join("go"), "");

    let clone = |path: &Path, attrs: u64, clear: u64| {
        let tree = sys::open_tree_clone(open_path(path).as_fd()).unwrap();
        sys::set_mount_attr(tree.as_fd(), attrs, clear).unwrap();
        tree
    };
    let ro = sys::MOUNT_ATTR_RDONLY | sys::MOUNT_ATTR_NOSUID | sys::MOUNT_ATTR_NODEV;
    let top_tree = clone(&frozen, ro, 0);
    let sub_tree = clone(&frozen_sub, ro, 0);
    let out_tree = clone(&out, sys::MOUNT_ATTR_NOSUID | sys::MOUNT_ATTR_NODEV, sys::MOUNT_ATTR_RDONLY);
    let identity = |path: &Path| sys::identity(open_path(path).as_fd()).unwrap();

    let mut top = Spec::new(&live, None, Some(identity(&live))).unwrap();
    top.primary = top_tree.as_raw_fd();
    let mut sub = Spec::new(&live.join("sub"), Some((0, live.as_path())), Some(identity(&live.join("sub")))).unwrap();
    sub.primary = sub_tree.as_raw_fd();
    let missing = Spec::new(&live.join("missing"), Some((0, live.as_path())), None).unwrap();
    let shadow = Spec::new(&live.join("shadow"), Some((0, live.as_path())), None).unwrap();
    let notes = Spec::new(&live.join("notes"), Some((0, live.as_path())), None).unwrap();
    let mut writable = Spec::new(&out, None, Some(identity(&out))).unwrap();
    writable.primary = out_tree.as_raw_fd();
    writable.writable = true;

    let runtime = scratch.dir(runtime_dir);
    let previous = unsafe { libc::umask(0o077) };
    let mask = futo_backups_helper::snapshot::mask_tree(&runtime.join("mask"));
    unsafe { libc::umask(previous) };
    let mask = mask.unwrap();
    let started = namespace::start(Launch {
        runtime: runtime.clone(),
        mask: Some(mask),
        program: scratch.fake_restic(),
        args: fake_args(&out),
        env: Default::default(),
        stdout: open_output(&out.join("stdout")),
        stderr: open_output(&out.join("stderr")),
        credentials: nobody(),
        specs: vec![top, sub, missing, shadow, notes, writable],
    })
    .unwrap();
    assert_eq!(
        started.outcomes,
        vec![Outcome::Primary, Outcome::Primary, Outcome::Hidden, Outcome::Hidden, Outcome::Hidden, Outcome::Primary]
    );
    let status = started.exit.blocking_recv().unwrap().unwrap();
    assert!(status.success(), "{}", std::fs::read_to_string(out.join("stderr")).unwrap_or_default());
    let report = report(&out);
    assert_eq!(report.get("file").map(String::as_str), Some("frozen"));
    assert_eq!(report.get("sub").map(String::as_str), Some("frozen-sub"));
    assert_eq!(report.get("uid").map(String::as_str), Some("65534"));
    assert_eq!(report.get("top").map(String::as_str), Some("readonly"));
    assert_eq!(report.get("frozen").map(String::as_str), Some("writable"));
    assert_eq!(report.get("shadow").map(String::as_str), Some("0"));
    assert_eq!(report.get("notes").map(String::as_str), Some("0"));
    let mounts = std::fs::read(out.join("mountinfo")).unwrap();
    let mounts = futo_backups_helper::mountinfo::MountTable::parse(&mounts).unwrap();
    assert!(!mounts.iter().any(|mount| mount.mount_point == runtime), "mask source still mounted at {runtime:?}");
    assert_eq!(std::fs::read_to_string(live.join("file")).unwrap(), "live");
}

#[test]
fn nested_units_the_caller_cannot_reach_are_left_out() {
    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("reach");
    let folder = scratch.dir("folder");
    std::fs::create_dir_all(folder.join("open")).unwrap();
    std::fs::create_dir_all(folder.join("private")).unwrap();
    sh(&format!("chmod 755 '{}/open' && chmod 700 '{}/private'", folder.display(), folder.display()));
    scratch.mount("-t tmpfs", "tmpfs", &folder.join("open/tmp"));
    scratch.mount("-t tmpfs", "tmpfs", &folder.join("private/tmp"));
    let engine = scratch.engine(&scratch.fake_restic());

    let paths = |rows: Vec<Row>| rows.into_iter().map(|row| row.path).collect::<Vec<_>>();
    let as_nobody = paths(engine.probe(&[open_path(&folder)], Some(nobody())));
    assert!(as_nobody.contains(&folder.join("open/tmp")), "{as_nobody:?}");
    assert!(!as_nobody.contains(&folder.join("private/tmp")), "{as_nobody:?}");
    let as_root = paths(engine.probe(&[open_path(&folder)], None));
    assert!(as_root.contains(&folder.join("private/tmp")), "{as_root:?}");
    assert_eq!(unsafe { libc::geteuid() }, 0);
    assert!(std::fs::read_dir(folder.join("private")).is_ok());
}

#[test]
fn jobs_dropped_before_their_watcher_takes_them_are_cleaned_up() {
    use futo_backups_helper::engine::Launched;
    use std::sync::Arc;

    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("abandoned");
    let (_, top) = scratch.btrfs("fs");
    let folder = top.join("data");
    sh(&format!("mkdir '{}' && chown {NOBODY} '{}'", folder.display(), folder.display()));
    let out = scratch.out_dir("out", "echo never=1\n");
    let engine = Arc::new(scratch.engine(&scratch.fake_restic()));

    let launched = Launched::new(
        engine.clone(),
        engine.start(request(&[&folder], &[&out], &out, fake_args(&out), HashMap::new())).unwrap(),
    );
    let id = launched.job().id.clone();
    assert!(engine.is_active(&id));
    assert_eq!(snapshot_count(&top), 1);
    assert!(sh_quiet("pgrep -f '[f]ake-restic'"));

    drop(launched);

    wait_until("the abandoned backup to be cleaned up", Duration::from_secs(30), || {
        !engine.is_active(&id) && snapshot_count(&top) == 0
    });
    assert!(!sh_quiet("pgrep -f '[f]ake-restic'"));
    assert!(!engine.has_leftovers());
    assert!(!out.join("report").exists());
}

#[test]
fn running_jobs_are_stopped_and_cleaned_up_when_a_test_fails() {
    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("running-guard");
    let (_, top) = scratch.btrfs("fs");
    let folder = top.join("data");
    sh(&format!("mkdir '{}' && chown {NOBODY} '{}'", folder.display(), folder.display()));
    let out = scratch.out_dir("out", "setsid sleep 3232 </dev/null >/dev/null 2>&1 &\nsleep 3233\n");
    let engine = scratch.engine(&scratch.fake_restic());
    let fake = format!("pgrep -f '{}/[f]ake-restic'", scratch.root.display());
    let descendant = |seconds: u32| sh_quiet(&format!("pgrep -u {NOBODY} -f '[s]leep {seconds}'"));

    let job = Running::start(&engine, request(&[&folder], &[&out], &out, fake_args(&out), HashMap::new()));
    let id = job.id.clone();
    assert!(engine.is_active(&id));
    assert_eq!(snapshot_count(&top), 1);
    assert!(sh_quiet(&fake));
    write(&out.join("go"), "");
    wait_until("the backup to start its descendants", Duration::from_secs(10), || descendant(3232) && descendant(3233));
    let failure = "an assertion failed while the backup waited";
    let failed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
        let _running = job;
        panic!("{failure}");
    }));
    assert_eq!(failed.unwrap_err().downcast_ref::<String>().map(String::as_str), Some(failure));
    assert!(!engine.is_active(&id));
    assert_eq!(snapshot_count(&top), 0);
    assert!(!sh_quiet(&fake));
    assert!(!descendant(3232) && !descendant(3233));
    assert!(!engine.has_leftovers());
    assert!(!out.join("report").exists());
}

#[test]
fn folders_chosen_inside_a_snapshot_keep_their_mounts_live() {
    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("btrfs-chosen-inside");
    let (device, top) = scratch.btrfs("fs");
    sh(&format!("btrfs -q subvolume create {t}/@home && mkdir {t}/@home/alice", t = top.display()));
    let home = scratch.path("home");
    scratch.mount("-o subvol=@home", &device, &home);
    let alice = home.join("alice");
    let tmp = alice.join("tmp");
    scratch.mount("-t tmpfs", "tmpfs", &tmp);
    let nest = alice.join("nest");
    scratch.mount("-t tmpfs", "tmpfs", &nest);
    scratch.mount("-t tmpfs", "tmpfs", &nest.join("inner"));
    scratch.mount("-t tmpfs", "tmpfs", &nest.join("other"));
    let photos = nest.join("inner/photos");
    std::fs::create_dir(&photos).unwrap();
    write(&alice.join("file"), "before");
    write(&tmp.join("file"), "tmp");
    write(&photos.join("file"), "photo");
    write(&nest.join("other/file"), "other");
    let a = alice.display();
    sh(&format!("chown -R {NOBODY}:{NOBODY} {a}"));
    let out = scratch.out_dir(
        "out",
        &format!(
            "echo \"file=$(cat {a}/file)\"\necho \"tmp=$(cat {a}/tmp/file)\"\n\
             echo \"photo=$(cat {a}/nest/inner/photos/file)\"\n\
             if [ -d {a}/nest/other ] && [ -r {a}/nest/other ] && [ -x {a}/nest/other ] && \
             entries=$(ls -A {a}/nest/other); \
             then echo \"other=$(printf %s \"$entries\" | wc -c)\"; else echo other=unreadable; fi\n"
        ),
    );
    let engine = scratch.engine(&scratch.fake_restic());

    let mut job =
        Running::start(&engine, request(&[&alice, &tmp, &photos], &[&out], &out, fake_args(&out), HashMap::new()));
    assert_eq!(row(&job.rows, &alice).source, Source::Snapshot, "{:#?}", job.rows);
    assert_eq!(row(&job.rows, &tmp).source, Source::Live, "{:#?}", job.rows);
    assert_eq!(row(&job.rows, &nest).source, Source::Live, "{:#?}", job.rows);
    assert_eq!(row(&job.rows, &photos).source, Source::Live, "{:#?}", job.rows);
    assert_eq!(row(&job.rows, &nest.join("other")).source, Source::Skipped, "{:#?}", job.rows);
    write(&alice.join("file"), "after");
    write(&out.join("go"), "");
    assert!(job.wait().success());
    let report = report(&out);
    assert_eq!(report.get("file").map(String::as_str), Some("before"), "{report:#?}");
    assert_eq!(report.get("tmp").map(String::as_str), Some("tmp"), "{report:#?}");
    assert_eq!(report.get("photo").map(String::as_str), Some("photo"), "{report:#?}");
    assert_eq!(report.get("other").map(String::as_str), Some("0"), "{report:#?}");
    let cleaned = job.finish();
    assert!(cleaned.problems.is_empty(), "{:?}", cleaned.problems);
    assert_eq!(cleaned.removed, 1);
}

#[test]
fn writable_paths_nested_inside_a_snapshot_stay_writable() {
    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("btrfs-nested-writable");
    let (device, top) = scratch.btrfs("fs");
    sh(&format!("btrfs -q subvolume create {t}/@home && mkdir {t}/@home/alice", t = top.display()));
    let home = scratch.path("home");
    scratch.mount("-o subvol=@home", &device, &home);
    let alice = home.join("alice");
    let cache = alice.join("cache");
    let cache_tmp = cache.join("tmp");
    std::fs::create_dir_all(&cache_tmp).unwrap();
    write(&alice.join("file"), "before");
    let a = alice.display();
    sh(&format!("chown -R {NOBODY}:{NOBODY} {a}"));
    let (c, ct) = (cache.display(), cache_tmp.display());
    let out = scratch.out_dir(
        "out",
        &format!(
            "echo \"file=$(cat {a}/file)\"\n\
             if touch {a}/new 2>/dev/null; then echo folder=writable; else echo folder=readonly; fi\n\
             if echo cache > {c}/written; then echo cache=writable; else echo cache=readonly; fi\n\
             if echo tmp > {ct}/written; then echo tmp=writable; else echo tmp=readonly; fi\n\
             echo \"binds=$(awk -v c={c} -v t={ct} '$5==c || $5==t' /proc/self/mountinfo | wc -l)\"\n"
        ),
    );
    let engine = scratch.engine(&scratch.fake_restic());

    let mut job =
        Running::start(&engine, request(&[&alice], &[&out, &cache, &cache_tmp], &out, fake_args(&out), HashMap::new()));
    assert_eq!(row(&job.rows, &alice).source, Source::Snapshot, "{:#?}", job.rows);
    write(&alice.join("file"), "after");
    write(&out.join("go"), "");
    assert!(job.wait().success());
    let report = report(&out);
    let expected =
        [("file", "before"), ("folder", "readonly"), ("cache", "writable"), ("tmp", "writable"), ("binds", "2")];
    for (key, value) in expected {
        assert_eq!(report.get(key).map(String::as_str), Some(value), "{key} in {report:#?}");
    }
    assert_eq!(std::fs::read_to_string(cache.join("written")).unwrap(), "cache\n");
    assert_eq!(std::fs::read_to_string(cache_tmp.join("written")).unwrap(), "tmp\n");
    let cleaned = job.finish();
    assert!(cleaned.problems.is_empty(), "{:?}", cleaned.problems);
    assert_eq!(cleaned.removed, 1);
}

#[test]
fn mounts_covered_by_a_later_mount_are_left_out() {
    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("btrfs-covered");
    let (device, top) = scratch.btrfs("fs");
    sh(&format!("btrfs -q subvolume create {t}/@home && mkdir {t}/@home/alice", t = top.display()));
    let home = scratch.path("home");
    scratch.mount("-o subvol=@home", &device, &home);
    let alice = home.join("alice");
    let covering = alice.join("a");
    scratch.mount("-t tmpfs", "tmpfs", &covering.join("b"));
    let ext_device = scratch.loop_device("ext", "64M");
    sh(&format!("mkfs.ext4 -q {ext_device}"));
    scratch.mount("", &ext_device, &covering);
    std::fs::create_dir(covering.join("b")).unwrap();
    write(&covering.join("b/file"), "covered");
    let a = alice.display();
    sh(&format!("chown -R {NOBODY}:{NOBODY} {a}"));
    let out = scratch.out_dir("out", &format!("echo \"covered=$(cat {a}/a/b/file)\"\n"));
    let engine = scratch.engine(&scratch.fake_restic());

    let mut job = Running::start(&engine, request(&[&alice], &[&out], &out, fake_args(&out), HashMap::new()));
    assert_eq!(row(&job.rows, &alice).source, Source::Snapshot, "{:#?}", job.rows);
    assert_eq!(row(&job.rows, &covering).source, Source::Live, "{:#?}", job.rows);
    assert!(job.rows.iter().all(|row| row.path != covering.join("b")), "{:#?}", job.rows);
    write(&out.join("go"), "");
    assert!(job.wait().success());
    assert_eq!(report(&out).get("covered").map(String::as_str), Some("covered"));
    let cleaned = job.finish();
    assert!(cleaned.problems.is_empty(), "{:?}", cleaned.problems);
    assert_eq!(cleaned.removed, 1);
}

#[test]
fn btrfs_folders_with_too_many_nested_subvolumes_are_read_live() {
    use futo_backups_helper::constants::MAX_ENTRIES;

    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("btrfs-many");
    let (_, top) = scratch.btrfs("fs");
    let folder = top.join("data");
    let f = folder.display();
    let last = MAX_ENTRIES - 1;
    sh(&format!(
        "mkdir -p {f}/private {f}/many && btrfs -q subvolume create {f}/private/a && \
         btrfs -q subvolume create {f}/private/b && \
         for i in $(seq 0 {last}); do btrfs -q subvolume create {f}/many/$i; done && \
         echo data > {f}/many/{last}/file && chown -R {NOBODY}:{NOBODY} {f} && \
         chown 0:0 {f}/private && chmod 700 {f}/private"
    ));
    let engine = scratch.engine(&scratch.fake_restic());

    let probe = engine.probe(&[open_path(&folder)], Some(nobody()));
    assert_eq!(probe[0].source, Source::Live);
    let problem = probe[0].problem.as_ref().expect("the folder reports why it is read live");
    assert_eq!(problem.reason, Reason::Error);
    assert!(problem.detail.contains("too many nested subvolumes"), "{problem:?}");
    assert_eq!(probe.iter().filter(|row| row.path.starts_with(folder.join("many"))).count(), 0);

    let out = scratch.out_dir("out", &format!("echo \"last=$(cat {f}/many/{last}/file)\"\n"));
    write(&out.join("go"), "");
    let mut job = Running::start(&engine, request(&[&folder], &[&out], &out, fake_args(&out), HashMap::new()));
    assert_eq!(job.rows[0].source, Source::Live);
    assert!(job.wait().success());
    assert_eq!(report(&out).get("last").map(String::as_str), Some("data"));
    assert_eq!(job.finish().removed, 0);
}

#[test]
fn btrfs_subvolumes_outside_the_folder_do_not_count_toward_the_limit() {
    use futo_backups_helper::constants::MAX_ENTRIES;

    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("btrfs-outside");
    let (_, top) = scratch.btrfs("fs");
    let t = top.display();
    sh(&format!(
        "mkdir -p {t}/data {t}/elsewhere && btrfs -q subvolume create {t}/data/inner && \
         for i in $(seq 0 {MAX_ENTRIES}); do btrfs -q subvolume create {t}/elsewhere/$i; done && \
         chown -R {NOBODY}:{NOBODY} {t}/data {t}/elsewhere"
    ));
    let folder = top.join("data");
    let engine = scratch.engine(&scratch.fake_restic());

    let probe = engine.probe(&[open_path(&folder)], Some(nobody()));
    assert_eq!(probe[0].source, Source::Snapshot, "{:?}", probe[0]);
    assert_eq!(probe[0].problem, None);
    let nested: Vec<_> = probe.iter().filter(|row| row.nested).map(|row| row.path.clone()).collect();
    assert_eq!(nested, [folder.join("inner")]);
}

#[test]
fn btrfs_folders_beside_too_many_subvolumes_are_read_live() {
    use futo_backups_helper::constants::MAX_SUBVOLUME_REFS;

    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("btrfs-beside");
    let (_, top) = scratch.btrfs("fs");
    let t = top.display();
    sh(&format!(
        "mkdir -p {t}/data {t}/elsewhere && btrfs -q subvolume create {t}/data/inner && \
         for i in $(seq 1 {MAX_SUBVOLUME_REFS}); do btrfs -q subvolume create {t}/elsewhere/$i; done && \
         chown -R {NOBODY}:{NOBODY} {t}/data"
    ));
    let folder = top.join("data");
    let engine = scratch.engine(&scratch.fake_restic());

    let probe = engine.probe(&[open_path(&folder)], Some(nobody()));
    assert_eq!(probe[0].source, Source::Live, "{:?}", probe[0]);
    let problem = probe[0].problem.as_ref().expect("the folder reports why it is read live");
    assert_eq!(problem.reason, Reason::Error);
    assert!(problem.detail.contains("too many subvolumes to inspect"), "{problem:?}");
}

#[test]
fn failed_removals_count_against_the_snapshot_limit() {
    use futo_backups_helper::constants::MAX_SNAPSHOTS_TOTAL;
    use futo_backups_helper::journal::{Item, Journal, JournalStore};

    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("snapshot-limit");
    let (_, top) = scratch.btrfs("fs");
    let folder = top.join("data");
    sh(&format!("mkdir '{}' && chown {NOBODY} '{}'", folder.display(), folder.display()));
    let state = scratch.path("state");
    sys::ensure_root_only_dir(&state).unwrap();
    let store = || JournalStore::open(&state, Duration::ZERO).unwrap().expect("journal lock is free");
    let stuck = "00000000000000aa";
    let mut seeded = Journal::default();
    for name in 0..MAX_SNAPSHOTS_TOTAL - 1 {
        seeded.add(
            stuck,
            None,
            Item::Btrfs { fsid: "00".repeat(16), device: "/dev/null".into(), name: name.to_string() },
        );
    }
    store().save(&seeded).unwrap();
    let out = scratch.out_dir("out", "echo done=1\n");
    let engine = scratch.engine(&scratch.fake_restic());
    assert_eq!(engine.clean_all().problems.len(), MAX_SNAPSHOTS_TOTAL - 1);

    let mut job = Running::start(&engine, request(&[&folder], &[&out], &out, fake_args(&out), HashMap::new()));
    assert!(job.rows[0].snapshot(), "{:#?}", job.rows);
    let snapshot = top.join("@futo-backups-snapshots").join(&job.id).join("5");
    sh(&format!("btrfs property set -ts '{}' ro false", snapshot.display()));
    write(&out.join("go"), "");
    assert!(job.wait().success());
    let cleaned = job.finish();
    assert!(cleaned.problems.iter().any(|problem| problem.contains("not a read-only snapshot")), "{cleaned:?}");

    let mut job = Running::start(&engine, request(&[&folder], &[&out], &out, fake_args(&out), HashMap::new()));
    assert!(!job.rows[0].snapshot(), "{:#?}", job.rows);
    assert_eq!(job.rows[0].problem.as_ref().map(|problem| problem.detail.as_str()), Some("snapshot limit reached"));
    assert_eq!(snapshot_count(&top), 1);
    assert!(job.wait().success());
    assert_eq!(job.finish().removed, 0);

    sh(&format!("btrfs property set -ts '{}' ro true", snapshot.display()));
    drop(engine);
    let journal = store();
    let mut remaining = journal.load().unwrap();
    remaining.jobs.retain(|record| record.job != stuck);
    journal.save(&remaining).unwrap();
    drop(journal);
    let engine = scratch.engine(&scratch.fake_restic());
    let cleaned = engine.clean_all();
    assert!(cleaned.problems.is_empty(), "{:?}", cleaned.problems);
    assert_eq!(cleaned.removed, 1);
    assert_eq!(snapshot_count(&top), 0);

    let mut job = Running::start(&engine, request(&[&folder], &[&out], &out, fake_args(&out), HashMap::new()));
    assert!(job.rows[0].snapshot(), "{:#?}", job.rows);
    assert!(job.wait().success());
    assert_eq!(job.finish().removed, 1);
}

#[test]
fn cleanup_reports_and_retries_items_the_journal_could_not_forget() {
    use futo_backups_helper::constants::JOURNAL_FILE;

    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("unsaved-journal");
    let (_, top) = scratch.btrfs("fs");
    let folder = top.join("data");
    sh(&format!("mkdir '{}' && chown {NOBODY} '{}'", folder.display(), folder.display()));
    let out = scratch.out_dir("out", "echo done=1\n");
    write(&out.join("go"), "");
    let engine = scratch.engine(&scratch.fake_restic());

    let mut job = Running::start(&engine, request(&[&folder], &[&out], &out, fake_args(&out), HashMap::new()));
    assert!(job.rows[0].snapshot(), "{:#?}", job.rows);
    assert!(job.wait().success());
    let blocker = scratch.path("state").join(JOURNAL_FILE).with_extension("tmp");
    std::fs::create_dir(&blocker).unwrap();
    let cleaned = job.finish();
    assert_eq!(cleaned.removed, 1);
    assert!(cleaned.problems.iter().any(|problem| problem.contains("could not save the journal")), "{cleaned:?}");
    assert_eq!(snapshot_count(&top), 0);
    assert!(engine.has_leftovers());

    std::fs::remove_dir(&blocker).unwrap();
    let cleaned = engine.clean_all();
    assert!(cleaned.problems.is_empty(), "{:?}", cleaned.problems);
    assert_eq!(cleaned.removed, 0);
    assert!(!engine.has_leftovers());
}

#[test]
fn an_unreadable_journal_turns_snapshots_off() {
    use futo_backups_helper::engine::StartError;

    if !privileged() {
        return;
    }
    let mut scratch = Scratch::new("unreadable-journal");
    let (_, top) = scratch.btrfs("fs");
    let folder = top.join("data");
    sh(&format!("mkdir '{}' && chown {NOBODY} '{}'", folder.display(), folder.display()));
    let journal = scratch.dir("state").join("journal.json");
    write(&journal, "{not json");
    let out = scratch.out_dir("out", "echo never=1\n");
    let engine = scratch.engine(&scratch.fake_restic());

    let started = engine
        .start(request(&[&folder], &[&out], &out, fake_args(&out), HashMap::new()))
        .map(|job| Running::new(&engine, job).id.clone());
    assert!(
        matches!(&started, Err(StartError::Unsupported(message)) if message.contains("journal.json")),
        "{started:?}"
    );
    assert_eq!(snapshot_count(&top), 0);
    assert!(!top.join("@futo-backups-snapshots").exists());
    assert_eq!(std::fs::read_to_string(&journal).unwrap(), "{not json");
    assert!(!engine.clean_all().problems.is_empty());
}
