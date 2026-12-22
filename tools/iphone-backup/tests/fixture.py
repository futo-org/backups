import plistlib

DEVICE = "00000000-0000000000000001"
PAYLOAD = "ab/" + "ab" * 20


def fixture(folder, revision=1, device=DEVICE, encrypted=True, state="finished"):
    (folder / "ab").mkdir(parents=True, exist_ok=True)
    (folder / "00").mkdir(exist_ok=True)
    for name, metadata in [
        ("Info", {"Target Identifier": device, "Unique Identifier": device.upper()}),
        ("Status", {"SnapshotState": state, "UUID": str(revision)}),
        (
            "Manifest",
            {
                "IsEncrypted": encrypted,
                "BackupKeyBag": b"placeholder",
                "ManifestKey": b"placeholder",
            },
        ),
    ]:
        (folder / (name + ".plist")).write_bytes(
            plistlib.dumps(metadata, fmt=plistlib.FMT_BINARY)
        )
    (folder / "Manifest.db").write_bytes(b"SIMULATED MANIFEST - NOT AN APPLE BACKUP")
    (folder / PAYLOAD).write_bytes(
        b"Synthetic opaque payload " + str(revision).encode()
    )
    return folder
