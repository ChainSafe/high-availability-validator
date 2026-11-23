#!/usr/bin/env bash
set -euo pipefail

# Patroni invokes this once on the initial primary, before releasing the bootstrap lock.
# Application-role creation and secret distribution belong to the deployment.
# Root provisioning stores the password in Secrets Manager and delivers only this verifier.
verifier=$(head -c 1025 /etc/signer-postgres/admin-password.scram)
pattern='^SCRAM-SHA-256\$[1-9][0-9]{0,6}:[A-Za-z0-9+/]{1,128}={0,2}\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$'
if test "${#verifier}" -gt 1024 || ! [[ "$verifier" =~ $pattern ]]; then
  echo "Expected a PostgreSQL SCRAM-SHA-256 administrator verifier" >&2
  exit 1
fi

# Validation excludes SQL quoting characters; send through stdin, never command arguments.
# Keep one connection and serialize retries, including a retry after partial completion.
# This is initial provisioning, not password rotation or database replacement.
{
  printf "SELECT pg_advisory_lock(hashtext('signer-database-bootstrap'));\n"
  printf "SELECT 'ALTER ROLE postgres PASSWORD ''%s'';' WHERE EXISTS (SELECT FROM pg_authid WHERE rolname = 'postgres' AND rolpassword IS NULL)\n\\gexec\n" "$verifier"
  printf "SELECT 'CREATE DATABASE signer' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'signer')\n\\gexec\n"
} |
  /usr/bin/psql -X --quiet --no-password --set=ON_ERROR_STOP=1 \
    --host=/run/postgresql --username=postgres --dbname=postgres
unset verifier
