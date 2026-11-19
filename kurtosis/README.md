# Kurtosis devnet with the remote signer

Local testing only: plain HTTP, no bearer tokens, plaintext keys.

```bash
docker build --target kurtosis -t chainsafe/remote-signer:kurtosis .
kurtosis run --enclave ha-signer github.com/ethpandaops/ethereum-package --args-file kurtosis/network_params.yaml
```

Slow registry: `--build-arg NODE_IMAGE=node:24` builds from an image already on the machine.

## How it fits ethereum-package

`ethereum-package` knows one remote signer, Web3Signer, and starts it with a fixed command line
(`src/remote_signer/remote_signer_launcher.star`, checked at commit `d3014d6`). The image is configurable, the command is not.

The `kurtosis` image target has `kurtosis/entrypoint.sh` as its entry point. It translates:

| Web3Signer argument           | `remote-signer start` flag                                 |
| ----------------------------- | ---------------------------------------------------------- |
| `--http-listen-port`          | `--port`                                                   |
| `--metrics-port`              | `--metrics.port`                                           |
| `--network=<dir>/config.yaml` | `--paramsFile`, and `--genesisStateFile <dir>/genesis.ssz` |
| `--keystores-path`            | `--keystoresDir`                                           |
| `--keystores-passwords-path`  | `--secretsDir`                                             |
| everything else               | ignored                                                    |

It adds `--host 0.0.0.0 --metrics --metrics.address 0.0.0.0 --dataDir /data --dangerously-insecure`.
Arguments after `--` in `remote_signer_extra_params` are passed through.

Differences from the Web3Signer the package would start: slashing protection is on (file store in `/data`), and it cannot be turned off.

## Checks

```bash
kurtosis service logs ha-signer signer-1-lodestar-geth   # service name as printed by `kurtosis enclave inspect ha-signer`
curl http://127.0.0.1:<http port>/api/v1/eth2/publicKeys
curl http://127.0.0.1:<metrics port>/metrics | grep signer_sign_requests_total
```

## Status

Not run. Neither the image's entry point nor the devnet has been executed; the flags it maps to are covered by unit tests.
