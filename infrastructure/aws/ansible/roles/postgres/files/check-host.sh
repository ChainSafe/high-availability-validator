#!/usr/bin/env bash
set -euo pipefail

# Never initialize a database on the root filesystem when its persistent disk is missing.
mountpoint -q /var/lib/signer-postgres
test -w /var/lib/signer-postgres/data
test -w /var/lib/signer-postgres/etcd
test -c /dev/watchdog
test -w /dev/watchdog
for name in ca.crt node.crt node.key; do
  test -r "/etc/signer-postgres/tls/$name"
done
# Patroni uses the local peer-authenticated socket, never the emergency password.
if test -n "${PATRONI_SUPERUSER_PASSWORD:-}"; then
  echo "Do not deliver the administrator password to Patroni" >&2
  exit 1
fi
test -r /etc/signer-postgres/admin-password.scram
: "${PATRONI_REPLICATION_PASSWORD:?Deployment must supply the replication password}"

if test -f /var/lib/signer-postgres/data/PG_VERSION; then
  test "$(cat /var/lib/signer-postgres/data/PG_VERSION)" = "17"
fi
