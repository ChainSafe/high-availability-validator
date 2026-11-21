#!/bin/sh
# Entry point of the `kurtosis` image target. ethereum-package starts its remote signer with a
# fixed Web3Signer command line (src/remote_signer/remote_signer_launcher.star):
#
#   --http-listen-port=9000 --http-host-allowlist=* --metrics-enabled=true
#   --metrics-host-allowlist=* --metrics-host=0.0.0.0 --metrics-port=9001
#   eth2 --network=/network-configs/config.yaml
#   --keystores-path=/keystores/<dir> --keystores-passwords-path=/keystores/<dir>
#   --slashing-protection-enabled=false [remote_signer_extra_params...]
#
# This script maps the arguments it knows onto `remote-signer start` and ignores the rest.
# Arguments after a literal `--` in remote_signer_extra_params are passed to `remote-signer start`.
#
# Testing only: plain HTTP on all interfaces, no bearer tokens, keys in plaintext mode.
set -eu

port=9000
metrics_port=9001
network=""
keystores=""
secrets=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --http-listen-port=*) port="${1#*=}" ;;
    --metrics-port=*) metrics_port="${1#*=}" ;;
    --network=*) network="${1#*=}" ;;
    --keystores-path=*) keystores="${1#*=}" ;;
    --keystores-passwords-path=*) secrets="${1#*=}" ;;
    --) shift; break ;;
    *) ;;
  esac
  shift
done

if [ -z "$network" ] || [ -z "$keystores" ] || [ -z "$secrets" ]; then
  echo "kurtosis-entrypoint: --network, --keystores-path and --keystores-passwords-path are required" >&2
  exit 1
fi

# REMOTE_SIGNER_BIN: the executable to start; set by the e2e test to run this script outside the image
exec node "${REMOTE_SIGNER_BIN:-/usr/app/packages/remote-signer/bin/remote-signer.js}" start \
  --host 0.0.0.0 \
  --port "$port" \
  --metrics \
  --metrics.address 0.0.0.0 \
  --metrics.port "$metrics_port" \
  --paramsFile "$network" \
  --genesisStateFile "$(dirname "$network")/genesis.ssz" \
  --keystoresDir "$keystores" \
  --secretsDir "$secrets" \
  --dataDir "${REMOTE_SIGNER_DATA_DIR:-/data}" \
  --dangerously-insecure \
  "$@"
