# Local devnet

A [Kurtosis](https://docs.kurtosis.com/) devnet where the remote signer holds every validator key and lodestar validator clients sign through it.

> Not run yet by its developers. The configuration is written against `ethereum-package` at commit `d3014d6`; expect to adjust it.

```bash
docker build --target kurtosis -t chainsafe/remote-signer:kurtosis .
kurtosis run --enclave ha-signer github.com/ethpandaops/ethereum-package --args-file kurtosis/network_params.yaml
```

Then:

```bash
kurtosis enclave inspect ha-signer        # find the signer services and their ports
curl http://127.0.0.1:<http port>/api/v1/eth2/publicKeys
curl http://127.0.0.1:<metrics port>/metrics | grep signer_sign_requests_total
```

## How it works

`ethereum-package` supports one remote signer, Web3Signer, and starts it with a fixed command line. The image is configurable; the command is not. The `kurtosis` image target therefore has an entry point that accepts Web3Signer's arguments and starts `remote-signer start` in plaintext mode with the devnet's config, genesis state and generated keystores.

It runs with `--dangerously-insecure` on `0.0.0.0`: plain HTTP, no tokens. Devnet only.

Unlike the Web3Signer that the package would start, slashing protection is on.

To pass extra flags to the signer, add them after `--` in `remote_signer_extra_params`:

```yaml
remote_signer_extra_params: ["--", "--logLevel", "debug"]
```

Details: `kurtosis/README.md`.
