#!/bin/sh
# Runs the remote-signer executable with the Node.js binary shipped next to it.
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
exec "$here/node" "$here/../app/packages/remote-signer/bin/remote-signer.js" "$@"
