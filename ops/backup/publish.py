#!/usr/bin/env python3
"""Publish verified logical dumps in the production checkpoint bucket."""

import argparse
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
from uuid import uuid4


BUCKET = "sciscape-checkpoints-production"
PREFIX = "sql-backups/v1/"
STAMP_FORMAT = "%Y%m%dT%H%M%SZ"
ARCHIVE_SUFFIX = ".tar"
DUMP_TIMEOUT_SECONDS = 300
STORAGE_TIMEOUT_SECONDS = 120
HOURLY = re.compile(r"(\d{8}T\d{6}Z)-[0-9a-f]{12}\.tar")
DAILY = re.compile(r"\d{4}-\d{2}-\d{2}\.tar")
WEEKLY = re.compile(r"\d{4}-W\d{2}\.tar")


def required(name):
    value = os.environ.get(name)
    if not value:
        raise SystemExit(f"{name} is required")
    return value


def log(message):
    print(f"[{datetime.now(timezone.utc):%H:%M:%S}] {message}", flush=True)


def aws(*args, capture=False):
    endpoint = required("R2_ENDPOINT")
    if not re.fullmatch(r"https://[0-9a-f]{32}\.r2\.cloudflarestorage\.com", endpoint):
        raise SystemExit("R2_ENDPOINT must be the Cloudflare account's HTTPS S3 endpoint")
    try:
        return subprocess.run(
            ["aws", "--endpoint-url", endpoint, "--region", "auto", "--no-cli-pager", *args],
            check=True, capture_output=capture, text=True, timeout=STORAGE_TIMEOUT_SECONDS,
            env={
                **os.environ,
                "AWS_REQUEST_CHECKSUM_CALCULATION": "when_required",
                "AWS_RESPONSE_CHECKSUM_VALIDATION": "when_required",
            },
        ).stdout
    except subprocess.TimeoutExpired:
        raise SystemExit(f"Backup storage command timed out after {STORAGE_TIMEOUT_SECONDS} seconds") from None


def keys(tier):
    prefix = f"{PREFIX}{tier}/"
    result = aws(
        "s3api", "list-objects-v2", "--bucket", BUCKET, "--prefix", prefix,
        "--query", "Contents[].Key", "--output", "json", capture=True,
    )
    return {key for key in json.loads(result) or []
            if key.startswith(prefix) and "/" not in key[len(prefix):]}


def matching(keys_in_tier, pattern):
    return sorted(key for key in keys_in_tier if pattern.fullmatch(key.rsplit("/", 1)[-1]))


def completed_hourly():
    entries = keys("hourly")
    return [key for key in matching(entries, HOURLY) if key + ".verified.json" in entries]


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def remove(key):
    aws("s3api", "delete-object", "--bucket", BUCKET, "--key", key)


def keep_recent(tier, limit, pattern):
    for key in matching(keys(tier), pattern)[:-limit]:
        remove(key)


def promote(source, tier, period):
    key = f"{PREFIX}{tier}/{period}{ARCHIVE_SUFFIX}"
    if key not in keys(tier):
        aws("s3api", "copy-object", "--bucket", BUCKET, "--key", key, "--copy-source", f"{BUCKET}/{source}")


def trim_pre_migration(now):
    cutoff = (now - timedelta(days=30)).strftime(STAMP_FORMAT)
    entries = keys("pre-migration")
    for key in matching(entries, HOURLY):
        if key.rsplit("/", 1)[-1][:len(cutoff)] < cutoff:
            remove(key)
            if key + ".verified.json" in entries:
                remove(key + ".verified.json")


def trim_hourly(now):
    entries = keys("hourly")
    cutoff = (now - timedelta(days=1)).strftime(STAMP_FORMAT)
    for item in entries:
        key = item.removesuffix(".verified.json")
        name = key.rsplit("/", 1)[-1]
        if HOURLY.fullmatch(name) and name[:len(cutoff)] < cutoff:
            if key not in entries or key + ".verified.json" not in entries:
                remove(item)
    for expired in completed_hourly()[:-6]:
        remove(expired)
        remove(expired + ".verified.json")


def dump_database(work, context):
    command = [str(Path(__file__).with_name("backup.sh")), "--out-dir", str(work)]
    # Kill the subprocess group on timeout so the shell's database clients
    # and archive pipeline stop before the temporary directory is removed.
    with subprocess.Popen(command, stdout=subprocess.PIPE, env=context, text=True, start_new_session=True) as process:
        try:
            output, _ = process.communicate(timeout=DUMP_TIMEOUT_SECONDS)
        except (subprocess.TimeoutExpired, KeyboardInterrupt) as error:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()
            if isinstance(error, KeyboardInterrupt):
                raise
            raise SystemExit(f"Database dump and archive checks timed out after {DUMP_TIMEOUT_SECONDS} seconds") from None
        if process.returncode:
            raise SystemExit(f"Database dump failed with exit status {process.returncode}")
    return Path(output.strip())


def publish(kind):
    required("SCISCAPE_BACKUP_DATABASE_URL")
    required("AWS_ACCESS_KEY_ID")
    required("AWS_SECRET_ACCESS_KEY")
    now = datetime.now(timezone.utc)
    key = f"{PREFIX}{kind}/{now.strftime(STAMP_FORMAT)}-{uuid4().hex[:12]}{ARCHIVE_SUFFIX}"
    context = {
        **os.environ,
        "SCISCAPE_BACKUP_KIND": kind,
        "SCISCAPE_BACKUP_OBJECT_KEY": key,
        "SCISCAPE_BACKUP_GIT_SHA": subprocess.check_output(
            ["git", "-C", str(Path(__file__).resolve().parents[2]), "rev-parse", "HEAD"], text=True,
        ).strip(),
    }
    with tempfile.TemporaryDirectory(prefix="sciscape-dump-") as directory:
        work = Path(directory)
        dump = dump_database(work, context)
        log("Packaging dump and metadata")
        archive = work / "dump.tar"
        subprocess.run(["tar", "-cf", str(archive), "-C", str(work), dump.name, dump.with_suffix(".json").name], check=True)

        remote = f"s3://{BUCKET}/{key}"
        checksum = digest(archive)
        try:
            log("Uploading backup archive")
            aws("s3", "cp", str(archive), remote, "--only-show-errors")
            fetched = work / "verified.tar"
            log("Downloading backup archive for checksum verification")
            aws("s3", "cp", remote, str(fetched), "--only-show-errors")
            if digest(fetched) != checksum:
                raise SystemExit("Uploaded backup checksum mismatch")
        except (OSError, subprocess.CalledProcessError, SystemExit):
            # This key is unique to the attempt. Older complete backups are untouched.
            try:
                remove(key)
            except (OSError, subprocess.CalledProcessError):
                print(f"Could not remove the unverified upload: {remote}", flush=True)
            raise

        receipt = work / "verified.json"
        receipt.write_text(json.dumps({
            "archive": key,
            "archive_sha256": checksum,
            "archive_bytes": archive.stat().st_size,
            "verified_at": datetime.now(timezone.utc).isoformat(),
        }) + "\n", encoding="utf-8")
        log("Publishing backup verification receipt")
        aws("s3", "cp", str(receipt), remote + ".verified.json", "--only-show-errors")

    log(f"Verified backup: s3://{BUCKET}/{key}")
    if kind == "hourly":
        promote(key, "daily", now.date().isoformat())
        iso = now.isocalendar()
        promote(key, "weekly", f"{iso.year}-W{iso.week:02}")
        keep_recent("daily", 14, DAILY)
        keep_recent("weekly", 8, WEEKLY)
        trim_hourly(now)
        trim_pre_migration(now)


def latest_verified_hourly():
    completed = completed_hourly()
    if not completed:
        return None
    newest = completed[-1].rsplit("/", 1)[-1].split("-", 1)[0]
    return datetime.strptime(newest, STAMP_FORMAT).replace(tzinfo=timezone.utc)


def hourly_due(now):
    timestamp = latest_verified_hourly()
    return timestamp is None or now - timestamp >= timedelta(minutes=50)


def check_freshness():
    timestamp = latest_verified_hourly()
    if timestamp is None:
        raise SystemExit("No verified hourly backup exists")
    if datetime.now(timezone.utc) - timestamp > timedelta(hours=2):
        raise SystemExit(f"Latest verified hourly backup is older than 2 hours: {timestamp.isoformat()}")
    print(f"Latest verified hourly backup: {timestamp.isoformat()}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=("hourly", "pre-migration", "freshness", "hourly-due"))
    arguments = parser.parse_args()
    if arguments.kind == "freshness":
        check_freshness()
    elif arguments.kind == "hourly-due":
        print("true" if hourly_due(datetime.now(timezone.utc)) else "false")
    else:
        publish(arguments.kind)
