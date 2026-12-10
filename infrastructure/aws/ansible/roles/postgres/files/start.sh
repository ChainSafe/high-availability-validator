#!/usr/bin/env bash
set -euo pipefail

# Installation is repeatable and never initializes or removes cluster data.
/usr/local/libexec/install-signer-postgres-dependencies
exec 8>/run/lock/signer-postgres-bootstrap.lock
flock -x 8

# The deployment owns the volume and delivers certificates and credentials first.
mountpoint -q /var/lib/signer-postgres
test -x /usr/bin/postgres
test -x /opt/patroni/bin/patroni
test -x /usr/local/bin/etcd
case "$(/usr/bin/postgres --version)" in
  'postgres (PostgreSQL) 17.'*) ;;
  *) echo "PostgreSQL 17 is required" >&2; exit 1 ;;
esac
test "$(/opt/patroni/bin/patroni --version)" = "patroni 4.1.5"
case "$(/usr/local/bin/etcd --version)" in
  'etcd Version: 3.6.16'$'\n'*) ;;
  *) echo "etcd 3.6.16 is required" >&2; exit 1 ;;
esac
test -s /etc/signer-postgres/credentials.env
test -s /etc/signer-postgres/admin-password.scram
for name in ca.crt node.crt node.key; do
  test -s "/etc/signer-postgres/tls/$name"
done
if test -f /var/lib/signer-postgres/data/PG_VERSION; then
  test "$(cat /var/lib/signer-postgres/data/PG_VERSION)" = 17
fi

# Load the software watchdog without opening it, feeding it, or disarming an active watchdog.
# The matching modules-load/modprobe files make this setup persist after reboot.
udevadm control --reload-rules
modprobe softdog soft_noboot=0 soft_panic=0 nowayout=0
udevadm settle --timeout=10
test -c /dev/watchdog

chmod 0755 /var/lib/signer-postgres
install -d -o postgres -g postgres -m 0700 /var/lib/signer-postgres/data /var/lib/signer-postgres/etcd
chown root:root /etc/signer-postgres/credentials.env
chmod 0600 /etc/signer-postgres/credentials.env
chown postgres:postgres /etc/signer-postgres/admin-password.scram
chmod 0400 /etc/signer-postgres/admin-password.scram
chmod 0755 /etc/signer-postgres /etc/signer-postgres/tls
chmod 0644 /etc/signer-postgres/tls/ca.crt /etc/signer-postgres/tls/node.crt
chown postgres:postgres /etc/signer-postgres/tls/node.key
chmod 0600 /etc/signer-postgres/tls/node.key
chown postgres:postgres /dev/watchdog
chmod 0600 /dev/watchdog

# Patroni must be the only process allowed to start PostgreSQL.
if systemctl is-active --quiet postgresql.service; then
  echo "Standalone PostgreSQL is running; refusing to stop it" >&2
  exit 1
fi
systemctl disable postgresql.service
systemctl mask postgresql.service
systemctl daemon-reload
services_changed=no
for service in signer-etcd.service signer-postgres.service; do
  if ! systemctl is-enabled --quiet "$service"; then systemctl enable "$service"; services_changed=yes; fi
  if ! systemctl is-active --quiet "$service"; then systemctl start "$service"; services_changed=yes; fi
done
echo "services_changed=$services_changed"
