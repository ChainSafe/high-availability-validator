#!/usr/bin/env bash
set -euo pipefail

# Patroni invokes this once on the initial primary, before releasing the bootstrap lock.
# Application-role creation and secret distribution belong to the deployment.
exec /usr/bin/createdb --host=/run/postgresql --username=postgres signer
