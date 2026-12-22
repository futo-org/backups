import plistlib
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fixture import DEVICE, PAYLOAD, fixture

import iphone


class PhoneTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.root = self.home / "phone"
        self.ready = self.root / "ready"
        self.root.mkdir(mode=0o700)
        self.source = fixture(self.home / "example")
        self.before = iphone.import_backup(self.ready, self.source)

    def preserved(self):
        self.assertEqual(self.before, iphone.verify(self.ready))
        self.assertEqual(list(self.root.glob(".incoming-*")), [])

    def test_bad_replacements(self):
        for changes in (
            {"state": "uploading"},
            {"encrypted": False},
            {"device": "a" * 40},
            {"device": "../device"},
        ):
            with self.subTest(changes=changes):
                fixture(self.source, **changes)
                with self.assertRaises(iphone.Failure):
                    iphone.import_backup(self.ready, self.source)
                self.preserved()

    def test_no_usable_payload(self):
        for item in (
            "Info.plist",
            "Manifest.plist",
            "Manifest.db",
            "Status.plist",
            PAYLOAD,
        ):
            with self.subTest(item=item):
                fixture(self.source)
                (self.source / item).unlink()
                with self.assertRaises(iphone.Failure):
                    iphone.import_backup(self.ready, self.source)
                self.preserved()

    def test_plaintext_database(self):
        (self.source / "Manifest.db").write_bytes(b"SQLite format 3\x00")
        with self.assertRaises(iphone.Failure):
            iphone.import_backup(self.ready, self.source)
        self.preserved()

    def test_extra_symlink(self):
        (self.source / "elsewhere").symlink_to(self.home)
        with self.assertRaises(iphone.Failure):
            iphone.import_backup(self.ready, self.source)
        self.preserved()

    def test_hash_mismatch(self):
        (self.ready / iphone.BACKUP / DEVICE / PAYLOAD).write_bytes(b"changed")
        with self.assertRaises(iphone.Failure):
            iphone.verify(self.ready)

    def test_missing_or_extra_file(self):
        extra = self.ready / "extra"
        extra.touch()
        with self.assertRaises(iphone.Failure):
            iphone.verify(self.ready)
        extra.unlink()
        (self.ready / iphone.BACKUP / DEVICE / "00").rmdir()
        with self.assertRaises(iphone.Failure):
            iphone.verify(self.ready)

    def enter_locked_workspace(self):
        with iphone.workspace(self.root):
            self.fail("Concurrent workspace owner")

    def test_private_workspace_and_exclusion(self):
        with iphone.workspace(self.root), self.assertRaises(iphone.Failure):
            self.enter_locked_workspace()
        self.root.chmod(0o755)
        with self.assertRaises(iphone.Failure), iphone.workspace(self.root):
            self.fail("Shared workspace")

    def test_interrupted_publish(self):
        self.ready.rename(self.root / ".previous")
        with iphone.workspace(self.root):
            self.preserved()

    @patch("iphone.subprocess.run")
    def test_capture_options(self, run):
        def device(args, **kwargs):
            self.assertIn("-n", args)
            if args[0] == "idevice_id":
                return subprocess.CompletedProcess(args, 0, DEVICE.encode())
            self.assertIn(DEVICE, args)
            if args[0] == "ideviceinfo":
                return subprocess.CompletedProcess(args, 0, plistlib.dumps(True))
            if args[0] == "idevicebackup2":
                self.assertEqual(args[1:-1], ["-n", "-u", DEVICE, "backup"])
                target = Path(args[-1]) / DEVICE
                self.assertEqual(
                    (target / PAYLOAD).read_bytes(),
                    (self.source / PAYLOAD).read_bytes(),
                )
                fixture(target, 2)
            return subprocess.CompletedProcess(args, 0, b"")

        run.side_effect = device
        updated = iphone.capture(self.ready, DEVICE, True)
        self.assertNotEqual(updated, self.before)
        self.assertEqual(iphone.verify(self.ready), updated)
        self.assertEqual(run.call_count, 4)

    @patch("iphone.subprocess.run")
    @patch("iphone.mobile")
    def test_refuse_before_capture(self, mobile, run):
        for state in (plistlib.dumps(False), b"", b"true"):
            mobile.side_effect = [DEVICE.encode(), b"", state]
            with self.assertRaises(iphone.Failure):
                iphone.capture(self.ready, DEVICE, False)
        mobile.side_effect = [b""]
        with self.assertRaises(iphone.Failure):
            iphone.capture(self.ready, DEVICE, False)
        run.assert_not_called()
        self.preserved()

    @patch("iphone.subprocess.run")
    @patch("iphone.mobile")
    def test_failed_usb_or_stale_status(self, mobile, run):
        for error in (None, subprocess.CalledProcessError(1, "idevicebackup2")):
            mobile.side_effect = [DEVICE.encode(), b"", plistlib.dumps(True)]
            run.side_effect = error
            with self.assertRaises(
                iphone.Failure if error is None else subprocess.CalledProcessError
            ):
                iphone.capture(self.ready, DEVICE, False)
            self.assertNotIn("-n", run.call_args.args[0])
            self.preserved()

    @patch("iphone.futo")
    def test_wrong_profile_or_potential_prune(self, futo):
        profile = {
            "folders": [str(self.ready)],
            "schedule": {"schedule": "manual"},
            "retention": {"preset": "never"},
            "excludes": [],
        }
        for key, value in [
            ("folders", ["/"]),
            ("schedule", {"schedule": "hourly"}),
            ("retention", {"preset": "60d"}),
            ("excludes", ["*.plist"]),
        ]:
            answers = {**profile, key: value}
            futo.side_effect = lambda name, verb, answers=answers: answers[verb]
            with self.assertRaises(iphone.Failure):
                iphone.push(self.ready, "phone", 500)

    @patch("iphone.futo")
    def test_restore_cannot_overwrite(self, futo):
        with self.assertRaises(FileExistsError):
            iphone.recover("phone", "b" * 64, self.root)
        with self.assertRaises(iphone.Failure):
            iphone.recover("phone", "latest", self.home / "restored")
        futo.assert_not_called()
        self.preserved()

    @patch("iphone.futo")
    def test_size_mismatch_no_false_success(self, futo):
        futo.side_effect = [
            [str(self.ready)],
            {"schedule": "manual"},
            {"preset": "never"},
            [],
            [],
            {"kind": "backup", "status": "complete"},
            [{"id": "a" * 64, "paths": [str(self.ready)], "bytes": 0}],
        ]
        with self.assertRaisesRegex(iphone.Failure, "byte count"):
            iphone.push(self.ready, "phone", 500)
