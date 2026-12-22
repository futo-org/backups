"""Measure repository growth for unchanged and replaced opaque iOS payloads."""

import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile

from fixture import DEVICE, fixture


def measure(root):
    env = dict(os.environ, RESTIC_PASSWORD=secrets.token_hex(32),
               RESTIC_REPOSITORY=str(root / "repository"),
               RESTIC_CACHE_DIR=str(root / "cache"))

    def restic(*args):
        result = subprocess.run([os.environ.get("RESTIC", "restic"), *args],
                                check=True, env=env, stdout=subprocess.PIPE)
        return result.stdout.splitlines()

    restic("init")
    previous = None
    for run, changed in enumerate((16, 0, 1, 16)):
        ready = root / str(run) / "ready"
        if previous:
            shutil.copytree(previous, ready)
        folder = fixture(ready / "MobileSync/Backup" / DEVICE, revision=run)
        for index in range(changed):
            (folder / "ab" / ("ab" + f"{index:038x}")).write_bytes(os.urandom(1024**2))
        last = restic("backup", "--json", "--group-by", "host", "--host",
                      "FUTO Devices", "--exclude-caches", str(ready))[-1]
        stats = json.loads(last)
        print(json.dumps({key: stats[key] for key in (
            "total_bytes_processed", "data_added", "data_added_packed", "data_blobs")}))
        assert stats["data_added"] < (changed + 1) * 1024**2
        assert stats["data_added"] >= changed * 1024**2
        previous = ready
    restic("check", "--read-data")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp:
        measure(Path(temp))
