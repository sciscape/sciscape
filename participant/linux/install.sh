#!/usr/bin/env bash
# Run from a reviewed checkout on an Ubuntu 24.04 or Debian 13 systemd VM.
set -euo pipefail
umask 077
source_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
participant_user="${1:-sciscape}"
if [[ $# -gt 1 || ! "$participant_user" =~ ^[a-z][a-z0-9_-]{0,30}$ || "$participant_user" == root ]]; then
  echo "Usage: sudo bash participant/linux/install.sh [non-root-user]" >&2
  exit 2
fi
if [[ "$EUID" -ne 0 || ! -d /run/systemd/system ]]; then
  echo "Use a VM with root setup access and systemd running. Inspect the current platform before installing." >&2
  exit 1
fi
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends python3 python3-venv git curl gh bubblewrap ca-certificates dbus-user-session
if ! id "$participant_user" >/dev/null 2>&1; then
  useradd --create-home --user-group --shell /bin/bash "$participant_user"
fi
participant_uid="$(id -u "$participant_user")"
participant_dir="$(getent passwd "$participant_user" | cut -d: -f6)"
if [[ "$participant_uid" -eq 0 || "$participant_dir" != /* || "$participant_dir" == / ]]; then
  echo "The participant needs a non-root account with an absolute home directory." >&2
  exit 1
fi
probe_bubblewrap() {
  runuser -u "$participant_user" -- bwrap --unshare-user --unshare-pid --unshare-ipc --unshare-uts \
    --ro-bind / / --proc /proc --dev /dev --die-with-parent /usr/bin/true
}
if ! probe_bubblewrap; then
  # Ubuntu ships a profile that grants namespace creation to system bwrap and
  # restricts capabilities in its children. Keep the global userns policy.
  policy=/etc/apparmor.d/bwrap-userns-restrict
  if [[ -r /proc/sys/kernel/apparmor_restrict_unprivileged_userns \
        && "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns)" == 1 \
        && ! -e "$policy" && ! -L "$policy" ]] \
      && ! grep -qi bwrap /sys/kernel/security/apparmor/profiles; then
    apt-get install -y --no-install-recommends apparmor-profiles
    if [[ -f /usr/share/apparmor/extra-profiles/bwrap-userns-restrict ]]; then
      install -m 644 /usr/share/apparmor/extra-profiles/bwrap-userns-restrict "$policy"
      apparmor_parser -r "$policy"
    fi
  fi
  if ! probe_bubblewrap; then
    echo "Bubblewrap could not create its required namespaces. Ask the execution-host administrator to inspect namespace permissions and any existing AppArmor profiles, then retry." >&2
    exit 1
  fi
fi
install -d -m 755 /opt/sciscape-participant /opt/sciscape-participant/linux
umask 022
install -m 644 "$source_dir/setup.py" "$source_dir/requirements.txt" /opt/sciscape-participant/
install -m 644 "$source_dir/linux/runtime.py" "$source_dir/linux/setup-worker.sh" /opt/sciscape-participant/linux/
if [[ ! -x /opt/sciscape-participant/venv/bin/python ]]; then
  python3 -m venv /opt/sciscape-participant/venv
fi
/opt/sciscape-participant/venv/bin/pip install -r /opt/sciscape-participant/requirements.txt
umask 077
for directory in .local .local/share .local/share/sciscape .config .config/systemd; do
  install -d -m 700 -o "$participant_user" -g "$(id -gn "$participant_user")" "$participant_dir/$directory"
done
for directory in work artifacts audits claims state; do
  install -d -m 700 -o "$participant_user" -g "$(id -gn "$participant_user")" "$participant_dir/.local/share/sciscape/$directory"
done
install -d -m 700 -o "$participant_user" -g "$(id -gn "$participant_user")" "$participant_dir/.config/systemd/user"
for unit in sciscape-worker.service sciscape-check.service sciscape-check.timer; do
  install -m 600 -o "$participant_user" -g "$(id -gn "$participant_user")" "$source_dir/linux/$unit" "$participant_dir/.config/systemd/user/"
done
loginctl enable-linger "$participant_user"
systemctl start "user@$participant_uid.service"
runuser -u "$participant_user" -- env XDG_RUNTIME_DIR="/run/user/$participant_uid" \
  DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$participant_uid/bus" systemctl --user daemon-reload
echo "Participant tools installed. Log into the non-root account, complete GitHub and model-provider login, then follow participant/README.md."
