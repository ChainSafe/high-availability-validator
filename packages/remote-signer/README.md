# @chainsafe/remote-signer

High availability Ethereum remote signer. Web3Signer-compatible API, slashing protection checked and written before every slashable signature.

Status: runs without a TEE only. Testnets and review, not mainnet keys. Design: `specs/remote-signer/`; what is built: `specs/remote-signer/09-implementation.md`.

## Plaintext mode

Keys and settings from files and flags, as for a lodestar validator.

```bash
remote-signer start \
  --network hoodi \
  --importKeystores ./keystores \
  --importKeystoresPassword ./password.txt \
  --dataDir ./data
```

- API on `http://127.0.0.1:9000`. Point a validator client at it: `lodestar validator --network hoodi --externalSigner.url http://127.0.0.1:9000 --externalSigner.fetch`.
- `--dataDir` holds slashing protection. Never run two signers on one directory, and never delete it while the keys are in use.
- Custom network: `--paramsFile config.yaml --genesisStateFile genesis.ssz`.
- One password file per keystore: `--keystoresDir` and `--secretsDir`.

## Encrypted bundle

```bash
export REMOTE_SIGNER_PASSPHRASE='...'
remote-signer bundle create --out bundle.json \
  --network hoodi --store.type file --store.dir /data \
  --importKeystores ./keystores --importKeystoresPassword ./password.txt \
  --api.tls.cert cert.pem --api.tls.key key.pem --api.generateTokens
remote-signer bundle inspect bundle.json
remote-signer start --bundle bundle.json --host 0.0.0.0
```

The passphrase release is for development. KMS and TEE key release are not built yet.

## Exposure rules

| API has              | Loopback               | Other address                            |
| -------------------- | ---------------------- | ---------------------------------------- |
| TLS and tokens       | Starts                 | Starts                                   |
| No TLS, or no tokens | Starts, with a warning | Refuses, unless `--dangerously-insecure` |

Lodestar's validator client cannot send a bearer token yet, so it needs a signer without tokens.

## Hoodi

1. Build: `pnpm install && pnpm build`, or `docker build -t chainsafe/remote-signer .`.
2. Start the signer in plaintext mode (above) on the machine that holds the keystores.
3. Start the validator client with `--externalSigner.url` and `--externalSigner.fetch`, and without its own keystores.
4. Watch `curl http://127.0.0.1:9000/healthcheck` and, with `--metrics`, `signer_sign_requests_total` on port 8008.

Keys that have signed before must not be moved onto this signer yet: slashing protection import (EIP-3076) is not built.

Docker: mount the keystores and a volume for `--dataDir`; with `--host 0.0.0.0` the API needs TLS and tokens, or `--dangerously-insecure` on a private network.

## Kurtosis

See `kurtosis/README.md`.
