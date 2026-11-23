#!/usr/bin/env bash
set -euo pipefail

# The caller prepares the image, volume, certificates, credentials, and watchdog first.
mountpoint -q /var/lib/signer-postgres
test -x /usr/bin/postgres
test -x /opt/patroni/bin/patroni
test -x /usr/local/bin/etcd
case "$(/usr/bin/postgres --version)" in
  'postgres (PostgreSQL) 17.'*) ;;
  *) echo "The image must contain PostgreSQL 17" >&2; exit 1 ;;
esac
test "$(/opt/patroni/bin/patroni --version)" = "patroni 4.1.5"
case "$(/usr/local/bin/etcd --version)" in
  'etcd Version: 3.6.'*) ;;
  *) echo "The image must contain etcd 3.6" >&2; exit 1 ;;
esac
test -s /etc/signer-postgres/credentials.env
test -s /etc/signer-postgres/admin-password.scram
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
systemctl disable --now postgresql.service
systemctl mask postgresql.service
systemctl daemon-reload
systemctl enable --now signer-etcd.service signer-postgres.service
