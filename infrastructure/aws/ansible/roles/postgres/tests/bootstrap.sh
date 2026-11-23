#!/usr/bin/env bash
# Run in a PostgreSQL 17 container with this module mounted at /module read-only.
set -euo pipefail

install -d -o postgres -g postgres -m 0700 /tmp/bootstrap-test
install -d -o postgres -g postgres -m 0755 /run/postgresql /etc/signer-postgres
runuser -u postgres -- initdb -D /tmp/bootstrap-test --auth-local=peer --auth-host=scram-sha-256 >/dev/null
runuser -u postgres -- pg_ctl -D /tmp/bootstrap-test -l /tmp/bootstrap-test/server.log \
  -o '-k /run/postgresql' -w start >/dev/null
trap 'runuser -u postgres -- pg_ctl -D /tmp/bootstrap-test -m immediate -w stop >/dev/null' EXIT

sql() {
  runuser -u postgres -- /usr/bin/psql -X --quiet --tuples-only --no-align \
    --set=ON_ERROR_STOP=1 --host=/run/postgresql --username=postgres --dbname=postgres "$@"
}

# A disposable test credential; no deployment secret is used by this test.
sql -c "SET password_encryption = 'scram-sha-256'; CREATE ROLE expected_verifier PASSWORD 'test-only-admin-password';"
sql -c "SELECT rolpassword FROM pg_authid WHERE rolname = 'expected_verifier'" \
  > /etc/signer-postgres/admin-password.scram
chown postgres:postgres /etc/signer-postgres/admin-password.scram
chmod 0400 /etc/signer-postgres/admin-password.scram

runuser -u postgres -- bash /module/files/create-database.sh
test "$(sql -c "SELECT a.rolpassword = b.rolpassword FROM pg_authid a, pg_authid b WHERE a.rolname = 'postgres' AND b.rolname = 'expected_verifier'")" = t
test "$(sql -c "SELECT count(*) FROM pg_database WHERE datname = 'signer'")" = 1
PGPASSWORD=test-only-admin-password /usr/bin/psql -X --quiet --no-password \
  --host=127.0.0.1 --username=postgres --dbname=signer -c 'SELECT 1' >/dev/null

# Repeating bootstrap must preserve existing data and must not rotate an installed password.
runuser -u postgres -- /usr/bin/psql -X --quiet --set=ON_ERROR_STOP=1 \
  --host=/run/postgresql --dbname=signer -c "CREATE TABLE preserved (value text); INSERT INTO preserved VALUES ('keep me');"
database_oid=$(sql -c "SELECT oid FROM pg_database WHERE datname = 'signer'")
sql -c "CREATE ROLE changed_verifier PASSWORD 'different-test-only-password';"
sql -c "SELECT rolpassword FROM pg_authid WHERE rolname = 'changed_verifier'" \
  > /etc/signer-postgres/admin-password.scram
runuser -u postgres -- bash /module/files/create-database.sh
runuser -u postgres -- bash /module/files/create-database.sh
test "$(sql -c "SELECT oid FROM pg_database WHERE datname = 'signer'")" = "$database_oid"
test "$(sql -c "SELECT a.rolpassword = b.rolpassword FROM pg_authid a, pg_authid b WHERE a.rolname = 'postgres' AND b.rolname = 'expected_verifier'")" = t
test "$(runuser -u postgres -- /usr/bin/psql -X --quiet --tuples-only --no-align --host=/run/postgresql --dbname=signer -c 'SELECT value FROM preserved')" = 'keep me'

# Reject an injection attempt before issuing any SQL or printing its contents.
printf "%s\n" "invalid'; DROP DATABASE signer; --" > /etc/signer-postgres/admin-password.scram
if runuser -u postgres -- bash /module/files/create-database.sh > /tmp/bootstrap-error.log 2>&1; then
  echo "Malformed verifier was accepted" >&2
  exit 1
fi
test "$(cat /tmp/bootstrap-error.log)" = "Expected a PostgreSQL SCRAM-SHA-256 administrator verifier"
test "$(sql -c "SELECT count(*) FROM pg_database WHERE datname = 'signer'")" = 1
test "$(sql -c "SELECT a.rolpassword = b.rolpassword FROM pg_authid a, pg_authid b WHERE a.rolname = 'postgres' AND b.rolname = 'expected_verifier'")" = t

echo "PostgreSQL verifier bootstrap, safe reruns, SCRAM login, and malformed-input checks passed."
