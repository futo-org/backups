import http.server
import json
import shutil
import subprocess
import sys
import tarfile
import threading
from pathlib import Path

import server
from fixture import DEVICE, PAYLOAD, fixture

sys.path.insert(0, "/probe")
import iphone


def log(*args):
    print(*args, file=sys.stderr, flush=True)


def setup(folder):
    call = subprocess.run(
        [
            "futo-backups-cli",
            "setup",
            "--server",
            server.base + "/",
            "--device-name",
            "phone-test",
            "--accept-telemetry",
            "--name",
            "phone",
            "--folder",
            str(folder),
            "--no-default-excludes",
            "--schedule",
            "manual",
            "--retention",
            "never",
            "--non-interactive",
            "--save-key-to",
            "/tmp/test-only",
            "--json",
        ],
        check=True,
        capture_output=True,
        timeout=45,
    )
    assert "result" in json.loads(call.stdout.splitlines()[-1])


def simulator():
    folder = Path("/tmp/phone/ready")
    folder.mkdir(parents=True)
    setup(folder)
    snapshots = []
    for version in ("one", "two"):
        sample = Path("/samples") / version
        shutil.copytree(sample, folder, dirs_exist_ok=True)
        snapshot = iphone.push(folder, "phone", iphone.inventory(folder)["bytes"])
        log("Simulator", version, snapshot, iphone.inventory(folder))
        snapshots.append(snapshot)
    assert snapshots[0] != snapshots[1]
    shutil.rmtree(folder)
    for version, snapshot in zip(("one", "two"), snapshots):
        output = iphone.recover("phone", snapshot, Path("/tmp") / version)
        assert iphone.inventory(output) == iphone.inventory(Path("/samples") / version)
        log("PASS restored simulator revision", version, "with matching contents")
    with tarfile.open(fileobj=sys.stdout.buffer, mode="w|") as archive:
        for name in ("notes.sqlite", "track.bin"):
            archive.add(Path("/tmp/one/ready") / name, arcname=name)


def command(*args):
    done = subprocess.run(
        [sys.executable, "-B", "/probe/iphone.py", *args],
        stdout=subprocess.PIPE,
        check=True,
        timeout=120,
    )
    return json.loads(done.stdout)


def apple_layout():
    folder = Path("/tmp/phone")
    sample = Path("/tmp/synthetic") / DEVICE
    records = []
    for n in (1, 2):
        fixture(sample, n)
        staged = command("import", folder, sample)
        if n == 1:
            setup(folder / "ready")
        archived = command("archive", folder, "--backup", "phone")
        snapshot = archived.pop("snapshot")
        assert archived == staged
        records.append((snapshot, staged))
        log("Synthetic MobileSync layout", n, snapshot, staged)
    assert records[0][0] != records[1][0]
    assert all(
        b"Synthetic opaque payload" not in blob for blob in server.blobs.values()
    )
    shutil.rmtree(folder)
    shutil.rmtree(sample)
    for n, (snapshot, staged) in enumerate(records, 1):
        target = Path("/tmp") / f"restore-{n}"
        restored = command("recover", snapshot, target, "--backup", "phone")
        assert restored == staged
        payload = target / "ready" / iphone.BACKUP / DEVICE / PAYLOAD
        assert payload.read_bytes().endswith(str(n).encode())
        log("PASS recovered and verified synthetic MobileSync layout", n)


with http.server.ThreadingHTTPServer(("127.0.0.1", 9117), server.Api) as api:
    threading.Thread(target=api.serve_forever, daemon=True).start()
    if Path("/samples/one").exists():
        simulator()
    else:
        apple_layout()
    api.shutdown()
