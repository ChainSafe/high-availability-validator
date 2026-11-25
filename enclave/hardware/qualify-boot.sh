#!/bin/bash
# Run from the parent repository. Leaves the enclave running for KMS/lifecycle tests.
set -euo pipefail
variant=${1:?control or custom}
evidence=${2:?absolute evidence directory}
python3 enclave/hardware/launch.py start --eif "enclave/hardware/out/$variant/probe.eif" \
  --parent enclave/hardware/out/parent --output "$evidence"
nonce=$(openssl rand -hex 32)
printf '%s\n' "$nonce" > "$evidence/nonce.txt"
record() {
  local name=$1
  shift
  set +e
  "$@" > "$evidence/$name.log" 2>&1
  local status=$?
  set -e
  printf '%s\n' "$status" > "$evidence/$name.exit"
}
record baseline python3 enclave/hardware/parent-checks.py baseline --nonce "$nonce" --output "$evidence"
record attestation-verification /opt/nitro-hw/venv/bin/python enclave/hardware/verify-attestation.py \
  --attestation "$evidence/attestation.json" --root enclave/hardware/nitro-root.pem \
  --measurements "enclave/hardware/out/$variant/measurements.json" --nonce "$nonce"
record payloads python3 enclave/hardware/parent-checks.py payloads --repetitions 10 --output "$evidence"
record saturation python3 enclave/hardware/parent-checks.py saturation --seconds 30 --output "$evidence"
record flood python3 enclave/hardware/parent-checks.py flood --seconds 30 --output "$evidence"
nitro-cli describe-enclaves > "$evidence/enclaves-after.json"
