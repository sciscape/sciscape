#!/usr/bin/env bash
# Run on a disposable Ubuntu VM. Installs packages and creates a test account.
set -euo pipefail
if [[ "${CI:-}" != true || "$EUID" -ne 0 ]]; then
  echo "Run this integration test as root on the disposable CI VM." >&2
  exit 2
fi
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
participant_user=sciscapetest
apparmor_before="$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || true)"
bash "$repo/participant/linux/install.sh" "$participant_user"
[[ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || true)" == "$apparmor_before" ]]
participant_uid="$(id -u "$participant_user")"
runtime=/opt/sciscape-participant/linux/runtime.py
python=/opt/sciscape-participant/venv/bin/python
as_participant() {
  runuser -u "$participant_user" -- env HOME="/home/$participant_user" \
    XDG_RUNTIME_DIR="/run/user/$participant_uid" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$participant_uid/bus" "$@"
}
cleanup() {
  as_participant systemctl --user disable --now sciscape-worker.service sciscape-check.timer >/dev/null 2>&1 || true
}
diagnostics() {
  systemctl show "user@$participant_uid.service" --property=ActiveState,SubState,Result || true
  journalctl --no-pager -n 60 -u "user@$participant_uid.service" || true
  journalctl --no-pager -n 60 "_UID=$participant_uid" || true
}
trap cleanup EXIT
trap diagnostics ERR
as_participant "$python" "$runtime" configure --cpus 0.5 --memory-gib 0.25 -- /usr/bin/sleep 5
as_participant systemctl --user enable --now sciscape-worker.service sciscape-check.timer
as_participant systemctl --user is-active --quiet sciscape-worker.service
as_participant systemctl --user is-enabled --quiet sciscape-worker.service
[[ "$(loginctl show-user "$participant_user" --property=Linger --value)" == yes ]]
[[ "$(as_participant systemctl --user show sciscape-worker.service --property=MemoryMax --value)" == 268435456 ]]
control_group="$(as_participant systemctl --user show sciscape-worker.service --property=ControlGroup --value)"
[[ "$(cat "/sys/fs/cgroup$control_group/memory.max")" == 268435456 ]]
echo "Supervisor startup and kernel memory limit verified."
for ((attempt = 0; attempt < 45; attempt++)); do
  restarts="$(as_participant systemctl --user show sciscape-worker.service --property=NRestarts --value)"
  if [[ "$restarts" -gt 0 ]]; then
    break
  fi
  sleep 1
done
[[ "$restarts" -gt 0 ]]
[[ "$(as_participant systemctl --user show sciscape-worker.service --property=StartLimitIntervalUSec --value)" == 0 ]]
echo "Supervisor restarted after a successful exit."
as_participant "$python" "$runtime" configure --cpus 0.5 --memory-gib 0.25 -- /usr/bin/sleep infinity
as_participant systemctl --user restart sciscape-worker.service
first_pid="$(as_participant systemctl --user show sciscape-worker.service --property=MainPID --value)"
as_participant systemctl --user kill --signal=KILL --kill-whom=main sciscape-worker.service
for ((attempt = 0; attempt < 45; attempt++)); do
  next_pid="$(as_participant systemctl --user show sciscape-worker.service --property=MainPID --value)"
  if [[ "$next_pid" != 0 && "$next_pid" != "$first_pid" ]]; then
    as_participant systemctl --user is-active --quiet sciscape-worker.service
    break
  fi
  sleep 1
done
if [[ "$next_pid" == 0 || "$next_pid" == "$first_pid" ]]; then
  echo "Supervisor did not restart within the expected interval." >&2
  exit 1
fi
echo "Supervisor restarted after process failure. Restarting its systemd user manager."
systemctl stop "user@$participant_uid.service"
systemctl start "user@$participant_uid.service"
as_participant systemctl --user is-active --quiet sciscape-worker.service
as_participant systemctl --user is-active --quiet sciscape-check.timer
as_participant systemctl --user stop sciscape-worker.service
[[ "$(as_participant systemctl --user show sciscape-worker.service --property=SubState --value)" == dead ]]
echo "Supervisor failure recovery, user-manager restart, boot enablement, lingering, and memory cap verified."
