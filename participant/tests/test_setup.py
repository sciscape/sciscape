import argparse
import base64
import hashlib
import importlib.util
import os
import sys
import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import setup

runtime_spec = importlib.util.spec_from_file_location(
    "participant_runtime", Path(setup.__file__).parent / "linux/runtime.py"
)
runtime = importlib.util.module_from_spec(runtime_spec)
runtime_spec.loader.exec_module(runtime)


class FakeGitHub:
    """Model blobs, trees, commits, and fast-forward refs, including conflicts."""

    def __init__(self):
        self.repositories = {}
        self.blobs = {}
        self.trees = {"initial-tree": {}}
        self.commits = {"initial": {"tree": {"sha": "initial-tree"}, "parents": []}}
        self.head = "initial"
        self.login = "research-lab"
        self.fail_update = None
        self.updates = 0

    def create(self, name):
        self.repositories[name] = {
            "full_name": name,
            "private": False,
            "archived": False,
            "default_branch": "main",
            "permissions": {"push": True},
        }

    def __call__(self, endpoint, *, payload=None, method="GET"):
        if endpoint == "user":
            return {"login": self.login}
        parts = endpoint.split("/")
        repo = "/".join(parts[1:3])
        if repo not in self.repositories:
            raise setup.GitHubError(404)
        resource = "/".join(parts[3:])
        if not resource:
            return self.repositories[repo]
        if resource == "git/ref/heads/main":
            if self.head is None:
                raise setup.GitHubError(404)
            return {"object": {"sha": self.head}}
        if resource == "contents/README.md" and method == "PUT":
            self.trees["initial-tree"] = {
                "README.md": base64.b64decode(payload["content"])
            }
            self.head = "initial"
            return {"commit": {"sha": self.head}}
        if resource.startswith("git/commits/"):
            return self.commits[parts[-1]]
        if resource == "git/blobs":
            data = base64.b64decode(payload["content"])
            sha = hashlib.sha256(data).hexdigest()
            self.blobs[sha] = data
            return {"sha": sha}
        if resource == "git/trees":
            tree = dict(self.trees[payload["base_tree"]])
            tree.update(
                {entry["path"]: self.blobs[entry["sha"]] for entry in payload["tree"]}
            )
            sha = f"tree-{len(self.trees)}"
            self.trees[sha] = tree
            return {"sha": sha}
        if resource == "git/commits":
            sha = f"commit-{len(self.commits)}"
            self.commits[sha] = {
                "tree": {"sha": payload["tree"]},
                "parents": payload["parents"],
            }
            return {"sha": sha}
        if resource == "git/refs/heads/main" and method == "PATCH":
            self.updates += 1
            if self.fail_update:
                code, self.fail_update = self.fail_update, None
                # Another writer adds a file while setup is preparing its commit.
                self.trees["concurrent-tree"] = {"unrelated.md": b"retain this edit"}
                self.commits["concurrent"] = {
                    "tree": {"sha": "concurrent-tree"},
                    "parents": [self.head],
                }
                self.head = "concurrent"
                raise setup.GitHubError(code)
            if payload["force"] or self.commits[payload["sha"]]["parents"] != [
                self.head
            ]:
                raise setup.GitHubError(409)
            self.head = payload["sha"]
            return {}
        raise AssertionError(f"Unexpected GitHub operation {method} {resource}")

    def public(self, url):
        name = url.split("/main/", 1)[1]
        try:
            return self.trees[self.commits[self.head]["tree"]["sha"]][name]
        except KeyError:
            raise setup.SetupError("Public claim is not hosted yet.") from None


class SetupTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.home = Path(self.temporary.name)
        self.args = argparse.Namespace(
            root=self.home / "participant",
            name="Research Lab",
            archive=None,
            create_repositories=True,
        )
        self.github = FakeGitHub()
        self.real_command = setup.command
        self.patches = [
            patch.dict(
                os.environ,
                {"HOME": str(self.home), "SCI_HOME": str(self.home / ".sci")},
            ),
            patch.object(setup, "github", self.github),
            patch.object(setup, "public_bytes", self.github.public),
            patch.object(setup, "command", self.command),
        ]
        for item in self.patches:
            item.start()
            self.addCleanup(item.stop)

    def command(self, argv, **kwargs):
        if argv[:3] == ["gh", "repo", "create"]:
            self.github.create(argv[3])
            return ""
        return self.real_command(argv, **kwargs)

    def test_real_cli_setup_is_resumable_and_only_publishes_public_claim_pair(self):
        result = setup.initialize(self.args)
        key = (self.home / ".sci/key.pem").read_bytes()
        config = setup.read_json(self.args.root / "participant.json")
        stem = f"sci/keys/{result['public_key']}.json"
        files = self.github.trees[self.github.commits[self.github.head]["tree"]["sha"]]
        self.assertEqual(set(files), {stem, stem + ".sig"})
        self.assertNotIn(key, files.values())
        self.assertEqual(len(files[stem + ".sig"]), 64)
        self.assertEqual(config["account"], "research-lab")
        self.assertEqual(setup.initialize(self.args), result)
        self.assertEqual(self.github.updates, 1)
        self.assertEqual((self.home / ".sci/key.pem").read_bytes(), key)
        self.assertEqual(
            (self.args.root / "participant.json").stat().st_mode & 0o777, 0o600
        )
        self.assertTrue(
            all(
                (self.args.root / name).is_dir()
                for name in ["work", "artifacts", "audits", "state"]
            )
        )

    def test_recovers_from_interrupted_remote_write_without_rotating_key(self):
        self.github.fail_update = 503
        with self.assertRaises(setup.GitHubError):
            setup.initialize(self.args)
        config = setup.read_json(self.args.root / "participant.json")
        result = setup.initialize(self.args)
        self.assertEqual(config["public_key"], result["public_key"])
        files = self.github.trees[self.github.commits[self.github.head]["tree"]["sha"]]
        self.assertEqual(files["unrelated.md"], b"retain this edit")

    def test_empty_profile_repository_is_initialized(self):
        self.github.create("research-lab/.github")
        self.github.head = None
        self.assertEqual(setup.initialize(self.args)["status"], "ready")
        files = self.github.trees[self.github.commits[self.github.head]["tree"]["sha"]]
        self.assertIn("README.md", files)

    def test_concurrent_claim_commit_preserves_other_edits(self):
        self.github.fail_update = 422
        setup.initialize(self.args)
        self.assertEqual(self.github.updates, 2)
        files = self.github.trees[self.github.commits[self.github.head]["tree"]["sha"]]
        self.assertEqual(files["unrelated.md"], b"retain this edit")

    def test_claim_renewal_preserves_identity(self):
        result = setup.initialize(self.args)
        key = (self.home / ".sci/key.pem").read_bytes()
        expiry = (
            (datetime.now(UTC) + timedelta(days=1)).isoformat().replace("+00:00", "Z")
        )
        setup.sci(
            "claim",
            "github",
            "research-lab",
            "--name",
            "Research Lab",
            "--output",
            str(self.args.root / "claims"),
            "--expires",
            expiry,
        )
        stem = f"sci/keys/{result['public_key']}.json"
        hosted = self.github.trees[self.github.commits[self.github.head]["tree"]["sha"]]
        hosted[stem] = (
            self.args.root / "claims" / f"{result['public_key']}.json"
        ).read_bytes()
        hosted[stem + ".sig"] = (
            self.args.root / "claims" / f"{result['public_key']}.json.sig"
        ).read_bytes()
        self.assertEqual(
            setup.initialize(self.args)["public_key"], result["public_key"]
        )
        self.assertEqual((self.home / ".sci/key.pem").read_bytes(), key)
        self.assertEqual(self.github.updates, 2)

    def test_existing_custom_key_is_reused_and_missing_key_is_held(self):
        custom = self.home / "existing.pem"
        setup.sci("keygen", "--key", str(custom))
        key = custom.read_bytes()
        setup.write_json(self.home / ".sci/config.json", {"key": str(custom)})
        setup.initialize(self.args)
        self.assertEqual(custom.read_bytes(), key)
        self.assertFalse((self.home / ".sci/key.pem").exists())
        custom.unlink()
        with self.assertRaisesRegex(setup.SetupError, "original key"):
            setup.initialize(self.args)
        self.assertFalse(custom.exists())

    def test_readonly_check_rejects_stale_or_tampered_hosted_claim(self):
        result = setup.initialize(self.args)
        tree = self.github.trees[self.github.commits[self.github.head]["tree"]["sha"]]
        stem = f"sci/keys/{result['public_key']}.json"
        tree[stem] = tree[stem].replace(b"Research Lab", b"Another Name")
        with self.assertRaises(setup.SetupError):
            setup.check(self.args)
        self.assertEqual(self.github.updates, 1)

    def test_changed_login_and_key_permissions_are_rejected(self):
        setup.initialize(self.args)
        self.github.login = "another-account"
        with self.assertRaisesRegex(setup.SetupError, "different"):
            setup.initialize(self.args)
        self.github.login = "research-lab"
        (self.home / ".sci/key.pem").chmod(0o644)
        with self.assertRaisesRegex(setup.SetupError, "owner-only"):
            setup.check(self.args)

    def test_check_detects_a_different_active_cli_key(self):
        setup.initialize(self.args)
        setup.write_json(
            self.home / ".sci/config.json", {"key": str(self.home / "other.pem")}
        )
        with self.assertRaisesRegex(setup.SetupError, "selects another key"):
            setup.check(self.args)

    def test_check_does_not_initialize_or_generate_a_key(self):
        with self.assertRaises(setup.SetupError):
            setup.check(self.args)
        self.assertFalse(self.args.root.exists())
        self.assertFalse((self.home / ".sci").exists())

    def test_setup_lock_excludes_another_writer(self):
        with (
            setup.setup_lock(self.args.root),
            self.assertRaisesRegex(setup.SetupError, "in progress"),
        ):
            setup.initialize(self.args)

    def test_runtime_rejects_unbounded_or_oversized_limits(self):
        args = argparse.Namespace(cpus=2, memory_gib=4, command=["--", "/usr/bin/true"])
        with patch.object(
            runtime,
            "audit",
            return_value={
                "cpus": 1,
                "memory_headroom_bytes": 2**30,
                "cgroup_limits_visible": True,
            },
        ):
            with self.assertRaisesRegex(setup.SetupError, "limits exceed"):
                runtime.configure(args)
            args.cpus = float("nan")
            with self.assertRaises(setup.SetupError):
                runtime.configure(args)

    def test_cgroup_ancestor_limits_are_applied(self):
        files = {
            "/sys/fs/cgroup/team/cpu.max": "50000 100000",
            "/sys/fs/cgroup/team/memory.max": "1073741824",
            "/sys/fs/cgroup/cpu.max": "max 100000",
            "/sys/fs/cgroup/memory.max": "max",
        }
        with (
            patch.object(Path, "exists", lambda path: str(path) in files),
            patch.object(Path, "read_text", lambda path: files[str(path)]),
        ):
            self.assertEqual(
                runtime.limits(Path("/sys/fs/cgroup/team/worker"), 24, 8 * 2**30),
                (0.5, 2**30),
            )


if __name__ == "__main__":
    unittest.main()
