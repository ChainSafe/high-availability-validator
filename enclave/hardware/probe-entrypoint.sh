#!/bin/sh
/usr/local/bin/kernel-check
/usr/local/bin/raw-vsock > /tmp/raw-vsock.jsonl 2>&1 &
exec node /usr/app/packages/remote-signer/bin/remote-signer.js enclave-probe --tee nitro
