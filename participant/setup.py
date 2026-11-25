#!/usr/bin/env python3
"""Prepare a GitHub publisher using the installed SCI CLI and its public library."""

import argparse
import base64
import contextlib
import fcntl
import importlib.metadata
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.error import URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from pysci.accounts import normalize_account
from pysci.keys import load_private_key_pem, public_key_of
from pysci.records import verify_claim


class SetupError(Exception):
    pass


class GitHubError(SetupError):
    def __init__(self, status):
        self.status = status
        super().__init__(
            f"GitHub request failed (HTTP {status or 'unknown'}). Check gh authentication and repository access, then retry."
        )


def read_json(path):
    return json.loads(path.read_text()) if path.exists() else {}


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temporary = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "w") as handle:
            json.dump(value, handle, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def command(argv, *, payload=None):
    result = subprocess.run(
        argv, check=False, input=payload, text=True, capture_output=True, timeout=120
    )
    if result.returncode:
        # External errors can contain credentials or personal details.
        raise SetupError(
            f"{Path(argv[0]).name} failed. Run its documented status/help command and retry setup."
        )
    return result.stdout


def github(endpoint, *, payload=None, method="GET"):
    argv = ["gh", "api", "--hostname", "github.com", "--method", method, endpoint]
    if payload is not None:
        argv += ["--input", "-"]
    result = subprocess.run(
        argv,
        check=False,
        input=json.dumps(payload) if payload is not None else None,
        text=True,
        capture_output=True,
        timeout=60,
    )
    if result.returncode:
        match = re.search(r"HTTP (\d{3})", result.stderr)
        raise GitHubError(int(match[1]) if match else None)
    return json.loads(result.stdout) if result.stdout.strip() else {}


def sci(*args):
    executable = Path(sys.executable).parent / "sci"
    if not executable.is_file():
        raise SetupError(
            "Run setup.py with the virtual environment that contains sci-protocol."
        )
    body = json.loads(command([str(executable), *args, "--json"]))
    if body.get("status") != "ok":
        raise SetupError(
            "SCI did not complete the operation. Inspect the CLI status and retry."
        )
    return body["result"]


def public_key(path):
    info = path.stat()
    if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) & 0o077:
        raise SetupError(
            "The configured private key must belong to this user and have owner-only permissions."
        )
    try:
        return public_key_of(load_private_key_pem(path.read_bytes()))
    except (ValueError, TypeError):
        raise SetupError(
            "The configured key must be an unencrypted PKCS#8 Ed25519 key. Preserve the existing identity when converting it."
        ) from None


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def public_bytes(url):
    request = Request(url, headers={"User-Agent": "Sciscape-participant-setup/1"})
    try:
        with build_opener(NoRedirect).open(request, timeout=20) as response:
            data = response.read(65537)
        if len(data) > 65536:
            raise SetupError("The hosted claim exceeds the verification limit.")
        return data
    except URLError:
        raise SetupError(
            "Public claim retrieval failed. Check the printed claim URL and retry after GitHub propagation."
        ) from None


def check_claim(data, signature, config, key):
    result = verify_claim(
        data,
        signature,
        expected_public_key=key,
        requested_account=normalize_account("github", config["account"]),
    )
    if not result.ok or not result.claim or result.claim.name != config["name"]:
        raise SetupError(
            "The claim signature, identity, display name, or expiry does not match this setup."
        )
    return result.claim


def ensure_repository(name, create):
    try:
        repo = github(f"repos/{name}")
    except GitHubError as error:
        if error.status != 404:
            raise
        if not create:
            raise SetupError(
                "A configured repository is missing. Use --create-repositories when its public creation is authorized."
            ) from None
        command(["gh", "repo", "create", name, "--public"])
        repo = github(f"repos/{name}")
    if repo.get("full_name", "").lower() != name.lower():
        raise SetupError(
            "The repository has moved. Update the intended archive or claim location before continuing."
        )
    if (
        repo.get("private")
        or repo.get("archived")
        or not repo.get("permissions", {}).get("push")
    ):
        raise SetupError(
            "Both configured repositories must be public, writable, and unarchived."
        )
    return repo


def publish_claim(config, files):
    repo = config["profile_repository"]
    metadata = github(f"repos/{repo}")
    if metadata.get("private") or metadata["full_name"].lower() != repo.lower():
        raise SetupError(
            "The public claim repository has a different owner or is private."
        )
    try:
        github(f"repos/{repo}/git/ref/heads/main")
    except GitHubError as error:
        if error.status != 404:
            raise
        try:
            initial_sha = github(
                f"repos/{repo}/git/ref/heads/{metadata['default_branch']}"
            )["object"]["sha"]
        except GitHubError as initial_error:
            if initial_error.status != 404 or metadata.get("size", 0) != 0:
                raise
            initial = github(
                f"repos/{repo}/contents/README.md",
                method="PUT",
                payload={
                    "message": "Initialize public SCI claim repository",
                    "content": base64.b64encode(
                        b"# Public SCI identity claims\n"
                    ).decode(),
                    "author": {"name": "Sciscape setup", "email": "noreply@github.com"},
                },
            )
            initial_sha = initial["commit"]["sha"]
        if metadata["default_branch"] != "main":
            github(
                f"repos/{repo}/git/refs",
                method="POST",
                payload={"ref": "refs/heads/main", "sha": initial_sha},
            )
    # One commit updates the JSON and binary signature together. Fast-forward
    # updates retry from the current tree, preserving unrelated concurrent edits.
    for attempt in range(3):
        head = github(f"repos/{repo}/git/ref/heads/main")["object"]["sha"]
        commit = github(f"repos/{repo}/git/commits/{head}")
        tree = []
        for path, data in files.items():
            blob = github(
                f"repos/{repo}/git/blobs",
                method="POST",
                payload={
                    "content": base64.b64encode(data).decode(),
                    "encoding": "base64",
                },
            )
            tree.append(
                {"path": path, "mode": "100644", "type": "blob", "sha": blob["sha"]}
            )
        updated = github(
            f"repos/{repo}/git/trees",
            method="POST",
            payload={"base_tree": commit["tree"]["sha"], "tree": tree},
        )
        next_commit = github(
            f"repos/{repo}/git/commits",
            method="POST",
            payload={
                "message": "Update public SCI identity claim",
                "tree": updated["sha"],
                "parents": [head],
                "author": {"name": "Sciscape setup", "email": "noreply@github.com"},
            },
        )
        try:
            github(
                f"repos/{repo}/git/refs/heads/main",
                method="PATCH",
                payload={"sha": next_commit["sha"], "force": False},
            )
            return
        except GitHubError as error:
            if error.status not in (409, 422) or attempt == 2:
                raise
    raise SetupError("The claim repository is busy. Retry setup.")


def claim_files(config):
    stem = f"sci/keys/{config['public_key']}.json"
    base = f"https://raw.githubusercontent.com/{config['profile_repository']}/main/"
    return stem, base + stem, base + stem + ".sig"


@contextlib.contextmanager
def setup_lock(root):
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (root / "setup.lock").open("a") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SetupError(
                "Another setup is in progress for this directory."
            ) from None
        yield


def initialize(args):
    root = args.root
    with setup_lock(root):
        config_path = root / "participant.json"
        config = read_json(config_path)
        user = github("user")
        login = user["login"].lower()
        account = config.get("account", login)
        if account != login:
            raise SetupError(
                "GitHub is logged into a different account from this participant configuration."
            )
        name = args.name or config.get("name")
        if not name or not name.strip() or len(name) > 80:
            raise SetupError(
                "Supply the intended publisher display name with --name (1–80 characters)."
            )
        archive = args.archive or config.get("archive") or f"{account}/sci-publications"
        if not re.fullmatch(r"[A-Za-z0-9-]+/[A-Za-z0-9_.-]+", archive):
            raise SetupError("Use --archive OWNER/REPO.")
        if config and (
            name != config["name"] or archive.lower() != config["archive"].lower()
        ):
            raise SetupError(
                "This directory already has another name or archive configured. Reuse it or choose a separate --root."
            )
        sci_home = (
            Path(os.environ.get("SCI_HOME", Path.home() / ".sci"))
            .expanduser()
            .absolute()
        )
        cli_config = read_json(sci_home / "config.json")
        key_path = (
            Path(
                config.get("key_path") or cli_config.get("key") or sci_home / "key.pem"
            )
            .expanduser()
            .absolute()
        )
        if (config or cli_config.get("key")) and not key_path.exists():
            raise SetupError(
                "The configured key is missing. Restore the original key before resuming."
            )
        for directory in ("work", "artifacts", "audits", "claims", "state"):
            target = root / directory
            if key_path.resolve().is_relative_to(target.resolve()):
                raise SetupError(
                    "Keep the signing key outside work, artifacts, claims, audits, and state."
                )
            target.mkdir(mode=0o700, parents=True, exist_ok=True)
        if not key_path.exists():
            sci("keygen", "--key", str(key_path))
        key = public_key(key_path)
        if config and config["public_key"] != key.x:
            raise SetupError(
                "The key differs from the participant identity. Restore the configured key."
            )
        config = {
            "schema": 1,
            "account": account,
            "name": name,
            "archive": archive,
            "profile_repository": f"{account}/.github",
            "key_path": str(key_path),
            "public_key": key.x,
            "index": "https://sciscape.io",
        }
        write_json(config_path, config)
        if not cli_config.get("index"):
            sci("index", config["index"])
        ensure_repository(config["profile_repository"], args.create_repositories)
        ensure_repository(archive, args.create_repositories)
        data_path = root / "claims" / f"{key.x}.json"
        signature_path = data_path.with_suffix(".json.sig")
        renew = True
        if data_path.exists() and signature_path.exists():
            try:
                claim = check_claim(
                    data_path.read_bytes(), signature_path.read_bytes(), config, key
                )
                renew = claim.expires <= datetime.now(UTC) + timedelta(days=14)
            except SetupError:
                pass
        if renew:
            sci(
                "claim",
                "github",
                account,
                "--name",
                name,
                "--key",
                str(key_path),
                "--output",
                str(root / "claims"),
            )
        data, signature = data_path.read_bytes(), signature_path.read_bytes()
        check_claim(data, signature, config, key)
        stem, claim_url, signature_url = claim_files(config)
        try:
            unchanged = (
                public_bytes(claim_url) == data
                and public_bytes(signature_url) == signature
            )
        except SetupError:
            unchanged = False
        if not unchanged:
            publish_claim(config, {stem: data, stem + ".sig": signature})
        return check(args)


def check(args):
    config = read_json(args.root / "participant.json")
    if not config:
        raise SetupError("Run init to configure this participant directory.")
    key = public_key(Path(config["key_path"]))
    if config["public_key"] != key.x:
        raise SetupError(
            "The configured key differs from the saved participant identity."
        )
    sci_home = (
        Path(os.environ.get("SCI_HOME", Path.home() / ".sci")).expanduser().absolute()
    )
    cli_config = read_json(sci_home / "config.json")
    selected_key = (
        Path(cli_config.get("key") or sci_home / "key.pem").expanduser().resolve()
    )
    if selected_key != Path(config["key_path"]).resolve():
        raise SetupError(
            "The SCI CLI selects another key. Use the same SCI_HOME and key configuration as setup."
        )
    if github("user")["login"].lower() != config["account"]:
        raise SetupError("GitHub is logged into a different participant account.")
    ensure_repository(config["profile_repository"], False)
    ensure_repository(config["archive"], False)
    _, url, signature_url = claim_files(config)
    claim = check_claim(public_bytes(url), public_bytes(signature_url), config, key)
    return {
        "status": "ready",
        "account": {"type": "github", "id": config["account"]},
        "public_key": key.x,
        "claim_url": url,
        "claim_expires": claim.expires.isoformat(),
        "renewal_due": claim.expires <= datetime.now(UTC) + timedelta(days=14),
        "archive": f"https://github.com/{config['archive']}",
        "sci_version": importlib.metadata.version("sci-protocol"),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--root",
        type=lambda p: Path(p).expanduser().absolute(),
        default=Path.home() / ".local/share/sciscape",
    )
    subcommands = parser.add_subparsers(dest="action", required=True)
    setup = subcommands.add_parser(
        "init",
        help="Prepare and verify the GitHub identity and archive. Safe to repeat.",
    )
    setup.add_argument("--name")
    setup.add_argument(
        "--archive",
        help="OWNER/REPO; defaults to the signed-in account's sci-publications repository",
    )
    setup.add_argument(
        "--create-repositories",
        action="store_true",
        help="Create missing configured public repositories",
    )
    subcommands.add_parser(
        "check",
        help="Read-only check of the key, GitHub access, public claim, and archive",
    )
    args = parser.parse_args()
    os.umask(0o077)
    try:
        result = initialize(args) if args.action == "init" else check(args)
        print(json.dumps(result, indent=2))
    except (
        SetupError,
        OSError,
        ValueError,
        KeyError,
        subprocess.TimeoutExpired,
    ) as error:
        message = (
            str(error)
            if isinstance(error, SetupError)
            else "Setup could not complete. Check installed tools and local configuration, then retry."
        )
        print(
            json.dumps({"status": "needs_input", "message": message}), file=sys.stderr
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
