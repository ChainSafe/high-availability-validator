#!/usr/bin/env bash
set -euo pipefail
umask 022
changed=no

fail() { echo "$*" >&2; exit 1; }
test "$EUID" -eq 0 || fail "Run database installation as root"
. /etc/os-release
test "$ID" = amzn && test "$VERSION_ID" = 2023 || fail "Amazon Linux 2023 is required"

patroni_version=4.1.5
etcd_version=3.6.16
# Official v3.6.16 release asset SHA-256 digests, pinned here rather than fetched at boot.
# https://github.com/etcd-io/etcd/releases/tag/v3.6.16
case "$(uname -m)" in
  x86_64) architecture=amd64; etcd_sha256=c8c0d96d8292ef085deabbf735e9561d3d396768e4d606df005aa25964f21911 ;;
  aarch64) architecture=arm64; etcd_sha256=ad756ff27ba21e3488cfb84d00f3f4ad8d9b60a93e20f5be5b230a4aab1dc053 ;;
  *) fail "Only x86_64 and aarch64 hosts are supported" ;;
esac

# Standard AL2023 EC2 images include flock. Also support its minimal base image.
if ! command -v flock >/dev/null; then
  dnf install -y util-linux
  changed=yes
fi
mkdir -p /run/lock
exec 9>/run/lock/signer-postgres-install.lock
flock -x 9

# Refuse implicit upgrades, downgrades, and takeover of a standalone database.
if test -x /usr/bin/postgres; then
  case "$(/usr/bin/postgres --version)" in
    'postgres (PostgreSQL) 17.'*) ;;
    *) fail "Existing PostgreSQL is not version 17; a planned migration is required" ;;
  esac
fi
if command -v systemctl >/dev/null && systemctl is-active --quiet postgresql.service; then
  fail "Standalone PostgreSQL is running; refusing to take ownership of it"
fi
if test -x /opt/patroni/bin/python; then
  installed_patroni=$(/opt/patroni/bin/python -c '
from importlib.metadata import PackageNotFoundError, version
try:
    print(version("patroni"))
except PackageNotFoundError:
    pass
')
  test -z "$installed_patroni" || test "$installed_patroni" = "$patroni_version" ||
    fail "Existing Patroni differs from the pinned version; use a planned rolling upgrade"
fi
for binary in etcd etcdctl; do
  if test -e "/usr/local/bin/$binary"; then
    version_argument=--version
    if test "$binary" = etcdctl; then version_argument=version; fi
    case "$(/usr/local/bin/"$binary" "$version_argument")" in
      "etcd Version: $etcd_version"$'\n'*|"etcdctl version: $etcd_version"$'\n'*) ;;
      *) fail "Existing $binary differs from the pinned version; use a planned rolling upgrade" ;;
    esac
  fi
done

# Install missing packages only. Keep the AMI's versioned repository; never use --releasever=latest.
packages=()
for package in postgresql17 postgresql17-server python3.11 python3.11-pip ca-certificates tar gzip kmod util-linux systemd systemd-udev; do
  rpm -q "$package" >/dev/null || packages+=("$package")
done
if ! command -v curl >/dev/null; then packages+=(curl-minimal); fi
if test "${#packages[@]}" -gt 0; then
  if command -v systemctl >/dev/null && systemctl is-active --quiet signer-postgres.service; then
    fail "Refusing to install missing RPM dependencies underneath a running Patroni service"
  fi
  dnf install -y "${packages[@]}"
  changed=yes
fi

patroni_ready() {
  test -x /opt/patroni/bin/patroni &&
    test "$(/opt/patroni/bin/patroni --version)" = "patroni $patroni_version" &&
    /opt/patroni/bin/python -m pip check >/dev/null &&
    /opt/patroni/bin/python -c 'import patroni.dcs.etcd3, psycopg' >/dev/null
}
if ! patroni_ready; then
  if systemctl is-active --quiet signer-postgres.service; then
    fail "Refusing to repair dependencies underneath a running Patroni service"
  fi
  # A failed first installation can resume here. Never delete or clear the environment.
  /usr/bin/python3.11 -m venv /opt/patroni
  /opt/patroni/bin/python -m pip install --disable-pip-version-check --force-reinstall "patroni[etcd3,psycopg3]==$patroni_version"
  patroni_ready || fail "Patroni dependency verification failed"
  changed=yes
fi

if ! test -x /usr/local/bin/etcd || ! test -x /usr/local/bin/etcdctl; then
  changed=yes
  download_dir=$(mktemp -d)
  trap 'rm -rf -- "$download_dir"' EXIT
  archive="etcd-v$etcd_version-linux-$architecture.tar.gz"
  curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --retry 3 --connect-timeout 15 --max-time 300 \
    "https://github.com/etcd-io/etcd/releases/download/v$etcd_version/$archive" \
    --output "$download_dir/$archive"
  printf '%s  %s\n' "$etcd_sha256" "$download_dir/$archive" | sha256sum --check --status
  tar -xzf "$download_dir/$archive" --directory "$download_dir" --no-same-owner
  install -d -m 0755 /usr/local/bin
  for binary in etcd etcdctl; do
    if ! test -x "/usr/local/bin/$binary"; then
      # Same-filesystem rename prevents an interrupted copy from publishing a partial binary.
      install -m 0755 "$download_dir/etcd-v$etcd_version-linux-$architecture/$binary" "/usr/local/bin/.$binary.installing"
      mv -f "/usr/local/bin/.$binary.installing" "/usr/local/bin/$binary"
    fi
  done
fi

echo "PostgreSQL 17, Patroni $patroni_version, and etcd $etcd_version dependencies are installed."
echo "changed=$changed"
