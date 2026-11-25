#!/usr/bin/env python3
"""Configure a resource-limited systemd supervisor and record private readiness checks."""

import argparse
import json
import os
import shutil
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from setup import SetupError, check, command, read_json, write_json

ROOT = Path.home() / ".local/share/sciscape"


def limits(cgroup, cpu_count, physical_memory):
    """Inspect v2 cgroup ancestors, including the root, for effective ceilings."""
    cpu, memory = float(cpu_count), physical_memory
    for path in [cgroup, *cgroup.parents]:
        if not path.is_relative_to(Path("/sys/fs/cgroup")):
            break
        cpu_file, memory_file = path / "cpu.max", path / "memory.max"
        if cpu_file.exists():
            quota, period = cpu_file.read_text().split()
            if quota != "max":
                cpu = min(cpu, int(quota) / int(period))
        if memory_file.exists() and (value := memory_file.read_text().strip()) != "max":
            memory = min(memory, int(value))
    return cpu, memory


def audit():
    memory = {}
    for line in Path("/proc/meminfo").read_text().splitlines():
        key, value = line.split(":", 1)
        memory[key] = int(value.split()[0]) * 1024
    entries = Path("/proc/self/cgroup").read_text().splitlines()
    relative = next((entry[3:] for entry in entries if entry.startswith("0::")), None)
    cpus, ceiling = len(os.sched_getaffinity(0)), memory["MemTotal"]
    # A namespaced view can hide host ancestors. Report that limitation explicitly.
    cgroup = Path("/sys/fs/cgroup") / (relative or "/").lstrip("/")
    known = relative is not None and ".." not in cgroup.parts and cgroup.is_dir()
    if known:
        cpus, ceiling = limits(cgroup, cpus, ceiling)
    usage = None
    headroom = memory["MemAvailable"]
    if known:
        for path in [cgroup, *cgroup.parents]:
            if not path.is_relative_to(Path("/sys/fs/cgroup")):
                break
            maximum, current = path / "memory.max", path / "memory.current"
            if maximum.exists() and current.exists():
                value = maximum.read_text().strip()
                current_bytes = int(current.read_text())
                if path == cgroup:
                    usage = current_bytes
                if value != "max":
                    headroom = min(headroom, max(0, int(value) - current_bytes))
    return {
        "time": datetime.now(UTC).isoformat(),
        "source": "/proc, CPU affinity, visible cgroup-v2 ancestors, statvfs",
        "cpus": cpus,
        "memory_ceiling_bytes": ceiling,
        "memory_headroom_bytes": headroom,
        "cgroup_current_bytes": usage,
        "cgroup_limits_visible": known,
        "host_ancestors_outside_cgroup_namespace": "unknown",
        "gpu": "unknown",
        "disk_free_bytes": shutil.disk_usage(ROOT).free,
    }


def sandbox_probe():
    return command(
        [
            "bwrap",
            "--unshare-user",
            "--unshare-pid",
            "--unshare-ipc",
            "--unshare-uts",
            "--ro-bind",
            "/",
            "/",
            "--proc",
            "/proc",
            "--dev",
            "/dev",
            "--die-with-parent",
            "/usr/bin/true",
        ]
    )


def configure(args):
    report = audit()
    if not report["cgroup_limits_visible"]:
        raise SetupError(
            "Cgroup ceilings are unavailable. Inspect the execution host before configuring resource limits."
        )
    if (
        not 0 < args.cpus <= report["cpus"]
        or not 0 < args.memory_gib * 2**30 <= report["memory_headroom_bytes"]
    ):
        raise SetupError(
            "Requested limits exceed the observed CPU or available memory. Audit other workloads and select smaller limits."
        )
    if not args.command or args.command[0] != "--" or len(args.command) < 2:
        raise SetupError(
            "Supply -- followed by the existing supervisor executable and its arguments."
        )
    argv = args.command[1:]
    executable = Path(argv[0])
    if (
        not executable.is_absolute()
        or not executable.is_file()
        or not os.access(executable, os.X_OK)
    ):
        raise SetupError("Use an absolute, executable path for the supervisor command.")
    sandbox_probe()
    config = {
        "command": argv,
        "working_directory": str(ROOT / "work"),
        "cpus": args.cpus,
        "memory_bytes": int(args.memory_gib * 2**30),
    }
    write_json(ROOT / "supervisor.json", config)
    write_json(ROOT / "audits/machine-audit.json", report)
    directory = Path.home() / ".config/systemd/user/sciscape-worker.service.d"
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    (directory / "resources.conf").write_text(
        f"[Service]\nCPUQuota={args.cpus * 100:g}%\nMemoryMax={config['memory_bytes']}\n"
    )
    command(["systemctl", "--user", "daemon-reload"])
    print(
        "Supervisor configured. Start it with systemctl --user enable --now sciscape-worker.service sciscape-check.timer"
    )


def readiness(args):
    report = {"time": datetime.now(UTC).isoformat(), "checks": {}, "machine": audit()}
    for name, test in [
        ("github_publication", lambda: check(args)),
        ("bubblewrap", sandbox_probe),
    ]:
        try:
            test()
            report["checks"][name] = "ready"
        except (SetupError, OSError, ValueError, subprocess.TimeoutExpired):
            report["checks"][name] = "needs_attention"
    result = subprocess.run(
        [
            "systemctl",
            "--user",
            "show",
            "sciscape-worker.service",
            "--property=ActiveState,SubState,Result,MemoryCurrent,MemoryPeak,CPUUsageNSec,NRestarts",
        ],
        check=False,
        capture_output=True,
        text=True,
        timeout=15,
    )
    report["supervisor"] = dict(
        line.split("=", 1) for line in result.stdout.splitlines() if "=" in line
    )
    report["checks"]["supervisor"] = (
        "ready"
        if report["supervisor"].get("ActiveState") == "active"
        else "needs_attention"
    )
    report["agent_roster"] = (
        "unknown; use the configured scheduler's live status interface"
    )
    write_json(ROOT / "audits/readiness.json", report)
    print(json.dumps(report, indent=2))
    return 0 if all(value == "ready" for value in report["checks"].values()) else 1


def run():
    config = read_json(ROOT / "supervisor.json")
    if not config.get("command"):
        raise SetupError(
            "Configure the supervisor command before starting the service."
        )
    os.chdir(config["working_directory"])
    os.execv(config["command"][0], config["command"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    setup = commands.add_parser("configure")
    setup.add_argument("--cpus", type=float, required=True)
    setup.add_argument("--memory-gib", type=float, required=True)
    setup.add_argument("command", nargs=argparse.REMAINDER)
    commands.add_parser("check")
    commands.add_parser("run")
    args = parser.parse_args()
    args.root = ROOT
    os.umask(0o077)
    try:
        if args.action == "configure":
            configure(args)
        elif args.action == "check":
            return readiness(args)
        else:
            run()
    except (
        SetupError,
        OSError,
        ValueError,
        KeyError,
        subprocess.TimeoutExpired,
    ) as error:
        print(
            str(error)
            if isinstance(error, SetupError)
            else "Check the local runtime configuration and systemd user session.",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
