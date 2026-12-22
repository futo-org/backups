#!/usr/bin/env python3
"""Capture or import a completed encrypted iOS backup and archive it with FUTO."""

import argparse
import fcntl
import hashlib
import json
import os
import plistlib
import re
import shutil
import stat
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path

UDID = re.compile(r"(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{16}|[0-9a-fA-F]{40})")
BACKUP = Path("MobileSync/Backup")
RECORD = "futo-iphone.json"


class Failure(Exception):
    pass


def require(ok, message):
    if not ok:
        raise Failure(message)


def checked_id(value):
    require(
        isinstance(value, str) and UDID.fullmatch(value),
        "Expected an iOS device identifier.",
    )
    return value


def metadata(path):
    require(
        path.is_file()
        and not path.is_symlink()
        and path.stat().st_size <= 128 * 1024**2,
        f"Missing or invalid {path.name}.",
    )
    try:
        with path.open("rb") as stream:
            result = plistlib.load(stream)
    except Exception as exc:
        raise Failure(f"Cannot parse {path.name}.") from exc
    require(isinstance(result, dict), f"Invalid {path.name}.")
    return result


def validate(folder, expected=None):
    require(
        folder.is_dir() and not folder.is_symlink(),
        "Expected a device backup directory.",
    )
    info = metadata(folder / "Info.plist")
    device = checked_id(info.get("Target Identifier") or info.get("Unique Identifier"))
    for value in [expected, info.get("Unique Identifier")]:
        if value is not None:
            require(
                device.lower() == checked_id(value).lower(),
                "Device identifier mismatch.",
            )
    status = metadata(folder / "Status.plist")
    require(status.get("SnapshotState") == "finished", "Backup has not finished.")
    manifest = metadata(folder / "Manifest.plist")
    require(
        manifest.get("IsEncrypted") is True, "Apple backup encryption is not enabled."
    )
    for key in ("BackupKeyBag", "ManifestKey"):
        require(
            isinstance(manifest.get(key), bytes) and manifest[key],
            f"Missing {key} in Manifest.plist.",
        )
    db = folder / "Manifest.db"
    require(
        db.is_file() and not db.is_symlink() and db.stat().st_size > 0,
        "Missing or empty Manifest.db.",
    )
    with db.open("rb") as stream:
        require(
            stream.read(16) != b"SQLite format 3\x00",
            "Manifest.db appears to be unencrypted.",
        )
    require(
        any(
            item.is_dir()
            and not item.is_symlink()
            and re.fullmatch("[0-9a-fA-F]{2}", item.name)
            and any(
                child.is_file()
                and not child.is_symlink()
                and re.fullmatch("[0-9a-fA-F]{40}", child.name)
                and child.name[:2].lower() == item.name.lower()
                and child.stat().st_size > 0
                for child in item.iterdir()
            )
            for item in folder.iterdir()
        ),
        "No modern iOS backup payload found.",
    )
    return device


def inventory(root, *, sealed=False):
    digest = hashlib.sha256()
    count = size = 0

    def visit(folder):
        nonlocal count, size
        require(
            stat.S_ISDIR(folder.lstat().st_mode), "Expected a directory without links."
        )
        for path in sorted(folder.iterdir()):
            if sealed and folder == root and path.name == RECORD:
                continue
            before = path.lstat()
            relative = path.relative_to(root).as_posix().encode()
            if stat.S_ISDIR(before.st_mode):
                digest.update(b"D" + relative + b"\0")
                visit(path)
            else:
                require(
                    stat.S_ISREG(before.st_mode), "Refusing a link or special file."
                )
                digest.update(
                    b"F" + relative + b"\0" + before.st_size.to_bytes(8, "big")
                )
                with path.open("rb") as stream:
                    for chunk in iter(lambda: stream.read(1024**2), b""):
                        digest.update(chunk)
                count += 1
                size += before.st_size
            after = path.lstat()
            require(
                (before.st_ino, before.st_ctime_ns, before.st_size)
                == (after.st_ino, after.st_ctime_ns, after.st_size),
                "Backup changed during verification.",
            )

    visit(root)
    return {"files": count, "bytes": size, "sha256": digest.hexdigest()}


def seal(ready):
    devices = list((ready / BACKUP).iterdir())
    require(len(devices) == 1, "Expected exactly one iOS backup.")
    validate(devices[0], devices[0].name)
    record = {"format": "futo-iphone-v1", **inventory(ready)}
    with (ready / RECORD).open("x") as stream:
        json.dump(record, stream, sort_keys=True)
    return record


def verify(ready):
    record = ready / RECORD
    require(
        ready.is_dir()
        and not ready.is_symlink()
        and record.is_file()
        and not record.is_symlink()
        and record.stat().st_size < 4096,
        "Missing backup integrity record.",
    )
    expected = json.loads(record.read_text())
    actual = {"format": "futo-iphone-v1", **inventory(ready, sealed=True)}
    require(
        expected == actual,
        "Integrity check failed. Files differ from the captured backup.",
    )
    devices = list((ready / BACKUP).iterdir())
    require(len(devices) == 1, "Expected a single iOS backup.")
    validate(devices[0], devices[0].name)
    return actual


@contextmanager
def workspace(root):
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = root.lstat()
    require(
        stat.S_ISDIR(info.st_mode)
        and info.st_uid == os.geteuid()
        and info.st_mode & 0o077 == 0,
        "Use a private workspace owned by this user with mode 0700.",
    )
    with (root / ".lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise Failure("This workspace is already busy.") from exc
        ready, old = root / "ready", root / ".previous"
        if old.exists() and not ready.exists():
            old.rename(ready)
        yield ready


def stage(ready, populate):
    old = ready.parent / ".previous"
    require(not old.exists(), "Inspect .previous before staging another backup.")
    if ready.exists():
        verify(ready)
    with tempfile.TemporaryDirectory(dir=ready.parent, prefix=".incoming-") as tmp:
        candidate = Path(tmp) / "ready"
        (candidate / BACKUP).mkdir(parents=True)
        populate(candidate / BACKUP)
        record = seal(candidate)
        if ready.exists():
            previous = next((ready / BACKUP).iterdir())
            require(
                (candidate / BACKUP / previous.name).is_dir(),
                "Use a separate workspace per device.",
            )
            ready.rename(old)
        try:
            candidate.rename(ready)
        except BaseException:
            if old.exists() and not ready.exists():
                old.rename(ready)
            raise
        if old.exists():
            shutil.rmtree(old)
        return record


def import_backup(ready, source):
    require(not source.is_symlink(), "Select the backup directory directly.")
    source = source.resolve(strict=True)
    require(
        source != ready.parent.resolve()
        and source not in ready.resolve().parents
        and ready.parent.resolve() not in source.parents,
        "Keep the workspace separate from the source.",
    )
    device = validate(source)

    def copy(target):
        first = inventory(source)
        output = target / device
        shutil.copytree(source, output, symlinks=True)
        require(
            first == inventory(output) == inventory(source),
            "Source changed during import.",
        )

    return stage(ready, copy)


def mobile(command, *args, timeout=30):
    try:
        result = subprocess.run(
            [command, *args],
            check=False,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired as exc:
        raise Failure(
            f"{command} timed out. Check the connection and unlock the device."
        ) from exc
    if command == "idevice_id" and result.returncode:
        raise Failure(
            "Cannot list devices. Check usbmuxd or the network discovery service."
        )
    require(
        result.returncode == 0,
        f"{command} failed. Check pairing, the connection and approval on the phone.",
    )
    return result.stdout


def devices(network):
    raw = mobile("idevice_id", "-n" if network else "-l")
    return [checked_id(line) for line in raw.decode().splitlines() if line]


def capture(ready, device, network):
    checked_id(device)
    require(
        device in devices(network), "Selected device is unavailable on this transport."
    )
    args = (["-n"] if network else []) + ["-u", device]
    mobile("idevicepair", *args, "validate")
    encrypt = mobile(
        "ideviceinfo", *args, "-x", "-q", "com.apple.mobile.backup", "-k", "WillEncrypt"
    )
    try:
        enabled = plistlib.loads(encrypt)
    except Exception as exc:
        raise Failure("Cannot confirm encryption on this device.") from exc
    require(
        enabled is True,
        "Enable encrypted local backups in Finder or Apple Devices first.",
    )

    def collect(target):
        previous = ready / BACKUP / device
        prior = None
        if ready.exists():
            require(previous.is_dir(), "This workspace belongs to another device.")
            prior = (previous / "Status.plist").read_bytes()
            shutil.copytree(previous, target / device, symlinks=True)
        print(
            "Approve the backup on the device if prompted.", file=sys.stderr, flush=True
        )
        subprocess.run(
            ["idevicebackup2", *args, "backup", str(target)],
            check=True,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        require(
            (target / device / "Status.plist").read_bytes() != prior,
            "Device did not produce a fresh status.",
        )

    return stage(ready, collect)


def futo(name, *args):
    require(name and not name.startswith("-"), "Select a named FUTO backup.")
    proc = subprocess.run(
        ["futo-backups-cli", *args, "-b", name, "--json"],
        check=False,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    require(
        proc.returncode == 0,
        f"FUTO {args[0]} failed (exit {proc.returncode}). Check the CLI history.",
    )
    return json.loads(proc.stdout.splitlines()[-1])["result"]


def push(ready, name, expected_bytes):
    require(
        futo(name, "folders") == [str(ready)],
        "FUTO must back up only this workspace's ready directory.",
    )
    require(futo(name, "schedule")["schedule"] == "manual", "Select manual scheduling.")
    require(futo(name, "retention")["preset"] == "never", "Select keep-all retention.")
    for pattern in futo(name, "excludes"):
        path = Path(pattern)
        require(
            path.is_absolute()
            and not any(c in pattern for c in "*?[]\\")
            and path != ready
            and path not in ready.parents
            and ready not in path.parents,
            "Remove exclusion rules that could hide backup data.",
        )
    before = {s["id"] for s in futo(name, "snapshots")}
    run = futo(name, "run")
    require(
        run["kind"] == "backup" and run["status"] == "complete",
        "FUTO reported an incomplete run.",
    )
    fresh = [
        s
        for s in futo(name, "snapshots")
        if s["id"] not in before and s["paths"] == [str(ready)]
    ]
    require(len(fresh) == 1, "Could not identify a unique new FUTO snapshot.")
    require(
        fresh[0].get("bytes") == expected_bytes,
        "Snapshot byte count differs from staged backup.",
    )
    return fresh[0]["id"]


def recover(name, snapshot, target):
    require(
        re.fullmatch("[0-9a-f]{64}", snapshot),
        "Supply an exact 64-character snapshot ID.",
    )
    target.mkdir(mode=0o700, exist_ok=False)
    run = futo(name, "restore", snapshot, "--target", str(target))
    require(
        run["kind"] == "restore"
        and run["status"] == "complete"
        and not run.get("stoppedEarly"),
        "FUTO reported an incomplete restore.",
    )
    return target / "ready"


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for key, help_text in {
        "devices": "List device identifiers on the chosen transport.",
        "capture": "Create or update a local encrypted device backup.",
        "sync": "Capture and archive to a dedicated Linux FUTO profile.",
        "import": "Stage an existing encrypted Finder or Apple Devices backup.",
        "archive": "Send the verified staging folder to FUTO on Linux.",
        "recover": "Restore an exact snapshot into a new directory and check its contents.",
        "verify": "Check a staged or recovered ready directory.",
    }.items():
        command = commands.add_parser(key, help=help_text)
        if key in ("devices", "capture", "sync"):
            command.add_argument("--network", action="store_true")
        if key in ("capture", "sync", "import", "archive"):
            command.add_argument("workspace", type=Path)
        if key in ("capture", "sync"):
            command.add_argument("--udid", required=True)
        if key == "import":
            command.add_argument("source", type=Path)
        if key in ("archive", "recover", "sync"):
            command.add_argument("--backup", required=True)
        if key == "recover":
            command.add_argument("snapshot")
            command.add_argument("target", type=Path)
        if key == "verify":
            command.add_argument("ready", type=Path)
    args = parser.parse_args()
    if args.action == "devices":
        return {"devices": devices(args.network)}
    if args.action == "verify":
        return verify(args.ready)
    if args.action == "recover":
        return verify(recover(args.backup, args.snapshot, args.target.absolute()))
    if args.action == "import":
        source = args.source.resolve(strict=True)
        require(
            not args.workspace.resolve().is_relative_to(source),
            "Keep the workspace outside the backup source.",
        )
    with workspace(args.workspace.absolute()) as ready:
        if args.action in ("capture", "sync"):
            captured = capture(ready, args.udid, args.network)
            if args.action == "capture":
                return captured
        if args.action == "import":
            return import_backup(ready, args.source)
        record = verify(ready)
        snapshot = push(
            ready, args.backup, record["bytes"] + (ready / RECORD).stat().st_size
        )
        require(verify(ready) == record, "Source changed while archiving.")
        return {"snapshot": snapshot, **record}


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except (
        Failure,
        OSError,
        ValueError,
        KeyError,
        IndexError,
        TypeError,
        subprocess.SubprocessError,
    ) as exc:
        if isinstance(exc, Failure):
            message = str(exc)
        elif isinstance(exc, subprocess.CalledProcessError):
            message = f"Device backup failed (exit {exc.returncode}). Check device approval and free space."
        elif isinstance(exc, OSError):
            message = exc.strerror
        else:
            message = "Unexpected response or invalid backup data."
        sys.exit(f"Error: {message}")
