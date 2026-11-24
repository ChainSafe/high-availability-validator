# Remote signer

The remote signer holds validator keys and signs for a validator client over the [Web3Signer API](https://consensys.github.io/web3signer/web3signer-eth2.html). Before every block or attestation signature it checks and updates a slashing protection record, so a key cannot be made to sign two conflicting messages.

## Status

Preview. Use it on testnets and devnets, not with mainnet keys.

| Works today                                                      | Not yet                                        |
| ---------------------------------------------------------------- | ---------------------------------------------- |
| Keys from keystore files ([plaintext mode](./plaintext-mode.md)) | Running inside a TEE (AWS Nitro and others)    |
| Keys from an [encrypted bundle](./bundles.md) with a passphrase  | Bundles unlocked by a cloud KMS                |
| Web3Signer signing API, used by lodestar's validator client      | Bearer tokens from lodestar's validator client |
| Slashing protection on local disk or in DynamoDB                 | Slashing protection import / export (EIP-3076) |
| TLS, bearer tokens with two roles, Prometheus metrics            | S3 and PostgreSQL slashing stores              |

Two consequences to know before you start:

- **Fresh keys only.** There is no slashing protection import. A key that has signed elsewhere must not be moved onto this signer.
- **One slashing store per key set.** Two signers with the same keys and different stores can be slashed. With the file store that means one signer; several signers can share one [DynamoDB store](./dynamodb-store.md), which has been tested against an emulator only.

## Pages

| Page                                            | For                                                              |
| ----------------------------------------------- | ---------------------------------------------------------------- |
| [Install](./install.md)                         | Build from source or Docker                                      |
| [Quick start](./quick-start.md)                 | A signer and a lodestar validator client on Hoodi                |
| [Plaintext mode](./plaintext-mode.md)           | Keys and settings from files and flags                           |
| [Encrypted bundles](./bundles.md)               | Keys and settings in one encrypted file                          |
| [Securing the API](./security.md)               | TLS, bearer tokens, roles, what the signer refuses to start with |
| [Validator client](./validator-client.md)       | Connecting lodestar                                              |
| [Slashing protection](./slashing-protection.md) | What is stored, what is refused, what you must never do          |
| [DynamoDB store](./dynamodb-store.md)           | Slashing protection in a table several signers can share         |
| [API reference](./api.md)                       | Routes, status codes                                             |
| [Metrics and logs](./metrics.md)                | Prometheus metrics, health checks                                |
| [CLI reference](./cli.md)                       | Every command and flag                                           |
| [Local devnet](./kurtosis.md)                   | Kurtosis                                                         |
| [How it is tested](./testing.md)                | What is tested, how, and what is not covered                     |
| [Troubleshooting](./troubleshooting.md)         | Error messages and what to do                                    |
