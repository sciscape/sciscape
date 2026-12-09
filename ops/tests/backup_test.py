"""Regression checks for backup publication and retention."""

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import runpy
import signal
import subprocess
import unittest
from unittest.mock import patch


publish = runpy.run_path(str(Path(__file__).resolve().parents[1] / "backup" / "publish.py"))
module = publish["publish"].__globals__
PREFIX = publish["PREFIX"]


class BackupTest(unittest.TestCase):
    def test_only_direct_children_under_the_backup_prefix_are_listed(self):
        entries = [
            PREFIX + "hourly/valid.tar",
            PREFIX + "hourly/other/nested.tar",
            "unrelated/hourly/other.tar",
        ]
        with patch.dict(module, {"aws": lambda *_args, **_kwargs: json.dumps(entries)}):
            self.assertEqual(module["keys"]("hourly"), {entries[0]})

    def test_hourly_retention_ignores_incomplete_backups(self):
        complete = [f"{PREFIX}hourly/20261129T{hour:02}0000Z-123456789abc.tar" for hour in range(8)]
        incomplete = PREFIX + "hourly/20261129T080000Z-123456789abc.tar"
        entries = {*complete, *(key + ".verified.json" for key in complete), incomplete}
        with patch.dict(module, {"keys": lambda _: entries}):
            self.assertEqual(module["completed_hourly"]()[:-6], complete[:2])

    def test_scheduled_backup_is_due_at_fifty_minutes_or_without_a_receipt(self):
        archive = PREFIX + "hourly/20261208T170000Z-123456789abc.tar"
        incomplete = PREFIX + "hourly/20261208T174000Z-123456789abc.tar"
        entries = {archive, archive + ".verified.json", incomplete}
        with patch.dict(module, {"keys": lambda _: entries}):
            just_before_due = datetime(2026, 12, 8, 17, 49, 59, tzinfo=timezone.utc)
            self.assertFalse(module["hourly_due"](just_before_due))
            self.assertTrue(module["hourly_due"](datetime(2026, 12, 8, 17, 50, tzinfo=timezone.utc)))
            entries.remove(archive + ".verified.json")
            self.assertTrue(module["hourly_due"](just_before_due))

    def test_pre_migration_expiration_is_scoped_to_old_managed_archives(self):
        old = PREFIX + "pre-migration/20261029T000000Z-123456789abc.tar"
        recent = PREFIX + "pre-migration/20261128T000000Z-123456789abc.tar"
        other = PREFIX + "pre-migration/manual.tar"
        removed = []
        with patch.dict(module, {"keys": lambda _: {old, recent, other}, "remove": removed.append}):
            module["trim_pre_migration"](datetime(2026, 11, 29, tzinfo=timezone.utc))
        self.assertEqual(removed, [old])

    def test_promotion_keeps_the_first_backup_of_the_period(self):
        existing = PREFIX + "daily/2026-11-29.tar"
        with patch.dict(module, {"keys": lambda _: {existing}}):
            with patch.dict(module, {"aws": lambda *_args: self.fail("Unexpected copy")}):
                module["promote"]("source", "daily", "2026-11-29")

    def test_mismatched_download_stops_before_receipt_and_cleanup(self):
        calls = []

        def aws(*args):
            calls.append(args)
            if args[2].startswith("s3://"):
                Path(args[3]).write_bytes(b"corrupt upload")

        def create_archive(args, **_kwargs):
            self.assertEqual(args[0], "tar")
            Path(args[args.index("-cf") + 1]).write_bytes(b"archive")

        with patch.dict(os.environ, {
            "SCISCAPE_BACKUP_DATABASE_URL": "synthetic-db-url",
            "AWS_ACCESS_KEY_ID": "example",
            "AWS_SECRET_ACCESS_KEY": "example",
        }), patch.dict(module, {"aws": aws, "dump_database": lambda work, _: work / "test.dump"}), \
             patch.object(module["subprocess"], "check_output", return_value="a" * 40), \
             patch.object(module["subprocess"], "run", create_archive):
            with self.assertRaisesRegex(SystemExit, "checksum mismatch"):
                module["publish"]("hourly")
        remote = calls[0][3]
        self.assertEqual(calls[2:], [
            ("s3api", "delete-object", "--bucket", publish["BUCKET"], "--key",
             remote.split("/", 3)[3]),
        ])

    def test_dump_timeout_kills_process_group_and_does_not_publish(self):
        with patch.dict(os.environ, {
            "SCISCAPE_BACKUP_DATABASE_URL": "synthetic-db-url",
            "AWS_ACCESS_KEY_ID": "example",
            "AWS_SECRET_ACCESS_KEY": "example",
        }), patch.object(subprocess, "check_output", return_value="a" * 40), \
             patch.object(subprocess, "Popen") as popen, patch.object(os, "killpg") as kill_group, \
             patch.dict(module, {"aws": lambda *_args: self.fail("Timed-out dump reached storage")}):
            process = popen.return_value.__enter__.return_value
            process.pid = 12345
            process.communicate.side_effect = subprocess.TimeoutExpired("backup.sh", 300)
            with self.assertRaisesRegex(SystemExit, "archive checks timed out after 300 seconds"):
                module["publish"]("pre-migration")
        self.assertTrue(popen.call_args.kwargs["start_new_session"])
        process.communicate.assert_called_once_with(timeout=300)
        kill_group.assert_called_once_with(12345, signal.SIGKILL)
        process.wait.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
