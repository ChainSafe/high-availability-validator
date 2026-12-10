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

Run on 2026-11-21: Kurtosis 1.23.0, `ethereum-package` `35147d1`, `chainsafe/lodestar:latest` (v1.51.0). Two signers with 128 keys each signed every duty of the chain; finality was reached. Results and the adversarial runs: `docs/pages/remote-signer/testing.md`.

## Adversarial tests

`adversarial/rogue.py` attacks the signers of a running devnet (double proposals, double and surround votes, races against the honest validator client, future and wrong-network messages, malformed input). `adversarial/audit.py` then reads the signers' history logs and checks that nothing slashable was signed. Usage is at the top of each file.

## Notes from running it

- `ethereum-package` needs Kurtosis 1.23.0 or newer.
- To run without fetching the package: clone it and pass the directory instead of the GitHub URL.
- Host ports change whenever a service is restarted; read them again with `kurtosis enclave inspect ha-signer` or `docker port <container>`.
- The image builds its dependencies in a cached layer. On a bad connection the first build can take several attempts; later builds only compile.

The boot floor applies with `--tee none` too. Start signers before genesis with more than the clock's
upper uncertainty plus two seconds of margin; the six-second slot configuration then signs epoch-zero
duties normally. Startup inside that margin or during epoch zero skips target zero and resumes at
target one with source zero. A later whole-fleet cold start can stall justification indefinitely; use
rolling restarts while other validators keep justification progressing. The entrypoint e2e test boots
with a future genesis and six-second slots and verifies block/attestation signatures at genesis.
