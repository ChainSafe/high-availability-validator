#!/usr/bin/env bash
# Run as root in a disposable AL2023 container with this module mounted at /module.
# Downloads and installs the real packages. No AWS resources or real credentials are used.
set -euo pipefail

mkdir -p /tmp/host-test/bin /tmp/host-test/services
export PATH="/tmp/host-test/bin:$PATH"
# Containers lack systemd as PID 1. Model only the service operations at this boundary.
cat > /tmp/host-test/bin/systemctl <<'SH'
#!/usr/bin/env bash
set -euo pipefail
action=$1
service=${!#}
case "$action" in
  is-active) test -e "/tmp/host-test/services/$service.active" ;;
  is-enabled) test -e "/tmp/host-test/services/$service.enabled" ;;
  start|enable)
    printf '%s %s\n' "$action" "$service" >> /tmp/host-test/service-actions
    if test "$action" = start; then state=active; else state=enabled; fi
    touch "/tmp/host-test/services/$service.$state"
    ;;
  disable|mask|daemon-reload) ;;
  *) echo "Unexpected service operation: $*" >&2; exit 1 ;;
esac
SH
chmod 0755 /tmp/host-test/bin/systemctl

# A real installation, followed by a repair of an interrupted Python dependency install.
bash /module/files/install-dependencies.sh
/usr/bin/postgres --version
/opt/patroni/bin/patroni --version
/usr/local/bin/etcd --version
/usr/local/bin/etcdctl version
psycopg_path=$(/opt/patroni/bin/python -c 'import psycopg; print(psycopg.__path__[0])')
mv "$psycopg_path" /tmp/host-test/interrupted-psycopg
touch /tmp/host-test/services/signer-postgres.service.active
if bash /module/files/install-dependencies.sh > /tmp/host-test/repair-error 2>&1; then
  echo "Dependencies were repaired under a running service" >&2; exit 1
fi
grep -q 'Refusing to repair dependencies' /tmp/host-test/repair-error
test ! -d "$psycopg_path"
rm /tmp/host-test/services/signer-postgres.service.active
bash /module/files/install-dependencies.sh
/opt/patroni/bin/python -c 'import patroni.dcs.etcd3, psycopg'

snapshot() {
  rpm -qa | sort
  /opt/patroni/bin/python -m pip freeze --all
  sha256sum /usr/bin/postgres /usr/local/bin/etcd /usr/local/bin/etcdctl /opt/patroni/bin/patroni
}
snapshot > /tmp/host-test/software-before

# A healthy rerun must succeed without another install or download, including concurrent reruns.
for command in dnf curl; do
  cat > "/tmp/host-test/bin/$command" <<'SH'
#!/usr/bin/env bash
echo "Unexpected package installation or download during a rerun" >&2
exit 1
SH
  chmod 0755 "/tmp/host-test/bin/$command"
done
bash /module/files/install-dependencies.sh &
first=$!
bash /module/files/install-dependencies.sh &
second=$!
wait "$first"
wait "$second"
snapshot > /tmp/host-test/software-after
cmp /tmp/host-test/software-before /tmp/host-test/software-after

# Do not silently upgrade/downgrade a different etcd version.
mv /usr/local/bin/etcd /usr/local/bin/etcd.saved
printf '#!/usr/bin/env bash\necho "etcd Version: 3.5.0"\n' > /usr/local/bin/etcd
chmod 0755 /usr/local/bin/etcd
if bash /module/files/install-dependencies.sh > /tmp/host-test/version-error 2>&1; then
  echo "An incompatible etcd version was accepted" >&2; exit 1
fi
grep -q 'planned rolling upgrade' /tmp/host-test/version-error
mv /usr/local/bin/etcd.saved /usr/local/bin/etcd

# Model the mount, udev, and kernel module boundary; never load a watchdog in Docker.
cat > /tmp/host-test/bin/mountpoint <<'SH'
#!/usr/bin/env bash
test -e /tmp/host-test/mounted
SH
cat > /tmp/host-test/bin/modprobe <<'SH'
#!/usr/bin/env bash
test "$*" = 'softdog soft_noboot=0 soft_panic=0 nowayout=0'
SH
printf '#!/usr/bin/env bash\nexit 0\n' > /tmp/host-test/bin/udevadm
chmod 0755 /tmp/host-test/bin/mountpoint /tmp/host-test/bin/modprobe /tmp/host-test/bin/udevadm
ln -s /dev/null /dev/watchdog
install -d /usr/local/libexec /etc/signer-postgres/tls /var/lib/signer-postgres
install -m 0755 /module/files/install-dependencies.sh /usr/local/libexec/install-signer-postgres-dependencies

expect_start_failure() {
  if bash /module/files/start.sh > /tmp/host-test/start-error 2>&1; then
    echo "Startup accepted missing or incompatible prerequisites" >&2; exit 1
  fi
  test ! -s /tmp/host-test/service-actions
}
expect_start_failure # No mount: no cluster data directories or services may be created.
test ! -d /var/lib/signer-postgres/data
touch /tmp/host-test/mounted
expect_start_failure # Mount supplied, but credentials and TLS material are still absent.

printf 'PATRONI_REPLICATION_PASSWORD=test-only\n' > /etc/signer-postgres/credentials.env
printf 'test-only-verifier\n' > /etc/signer-postgres/admin-password.scram
for file in ca.crt node.crt node.key; do
  printf 'test fixture: services are mocked\n' > "/etc/signer-postgres/tls/$file"
done
mkdir -p /var/lib/signer-postgres/data /var/lib/signer-postgres/etcd
printf '16\n' > /var/lib/signer-postgres/data/PG_VERSION
expect_start_failure
printf '17\n' > /var/lib/signer-postgres/data/PG_VERSION
printf 'preserve database contents\n' > /var/lib/signer-postgres/data/existing
printf 'preserve consensus state\n' > /var/lib/signer-postgres/etcd/existing
sha256sum /var/lib/signer-postgres/{data,etcd}/* /etc/signer-postgres/credentials.env \
  /etc/signer-postgres/admin-password.scram /etc/signer-postgres/tls/* > /tmp/host-test/state-before

# Reject takeover of an already-running standalone PostgreSQL installation.
touch /tmp/host-test/services/postgresql.service.active
expect_start_failure
rm /tmp/host-test/services/postgresql.service.active

bash /module/files/start.sh
bash /module/files/start.sh &
first=$!
bash /module/files/start.sh &
second=$!
wait "$first"
wait "$second"
sha256sum --check /tmp/host-test/state-before
test "$(grep -c '^start ' /tmp/host-test/service-actions)" = 2
test "$(grep -c '^enable ' /tmp/host-test/service-actions)" = 2
test "$(stat -c %U:%a /etc/signer-postgres/admin-password.scram)" = postgres:400
test "$(stat -c %U:%a /etc/signer-postgres/credentials.env)" = root:600
test "$(stat -c %U:%a /var/lib/signer-postgres/data)" = postgres:700
echo "Real dependency installation, partial-install recovery, concurrent reruns, state preservation, and startup guards passed."
