# CLI reference

```
remote-signer start              Run the remote signer
remote-signer bundle create      Build an encrypted bundle
remote-signer bundle inspect     Print a bundle's header, without decrypting
```

`--help` works on every command.

## `start`

| Flag                     | Default     | Meaning                                                                                                                      |
| ------------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `--bundle`               |             | Path or `file://` URI of an [encrypted bundle](./bundles.md). Repeatable. Without it: [plaintext mode](./plaintext-mode.md). |
| `--host`                 | `127.0.0.1` | API bind address                                                                                                             |
| `--port`                 | `9000`      | API port                                                                                                                     |
| `--metrics`              | `false`     | Serve Prometheus metrics                                                                                                     |
| `--metrics.port`         | `8008`      |                                                                                                                              |
| `--metrics.address`      | `127.0.0.1` |                                                                                                                              |
| `--logLevel`             | `info`      | `error`, `warn`, `info`, `verbose`, `debug`, `trace`                                                                         |
| `--history`              | `true`      | Write the signing history log                                                                                                |
| `--history.retention`    | `0`         | Days of history to keep. `0` keeps everything.                                                                               |
| `--dangerously-insecure` | `false`     | Allow plain HTTP and an API without tokens on a non-loopback address. Testing only.                                          |
| `--tee`                  | `none`      | Only `none` exists today                                                                                                     |

Plaintext mode only (not with `--bundle`):

| Flag                                            | Default   | Meaning                                |
| ----------------------------------------------- | --------- | -------------------------------------- |
| `--dataDir`                                     | required  | Slashing protection and history        |
| `--importKeystores`, `--keystore`               |           | Keystore file or directory, repeatable |
| `--importKeystoresPassword`, `--passphraseFile` |           | Password file for `--importKeystores`  |
| `--keystoresDir`                                |           | Keystores with one password file each  |
| `--secretsDir`                                  |           | Password files for `--keystoresDir`    |
| `--network`                                     | `mainnet` | Named network                          |
| `--paramsFile`                                  |           | Chain config YAML                      |
| `--genesisStateFile`                            |           | SSZ genesis state                      |
| `--genesisValidatorsRoot`                       |           | 0x-hex                                 |
| `--genesisTime`                                 |           | Unix seconds                           |
| `--api.tls.cert`, `--api.tls.key`               |           | PEM files                              |
| `--api.token.signing`, `--api.token.admin`      |           | Token files, repeatable                |

At least one of `--importKeystores` and `--keystoresDir` is required.

Environment:

| Variable                   | Meaning                                              |
| -------------------------- | ---------------------------------------------------- |
| `REMOTE_SIGNER_PASSPHRASE` | Unlocks passphrase bundles                           |
| `LODESTAR_PRESET`          | Consensus preset for custom networks, e.g. `minimal` |

Exit codes: `0` after a clean stop on `SIGINT` / `SIGTERM`; `1` on any start or stop failure. The signer never restarts itself.

## `bundle create`

| Flag                                                                                                                    | Default                      | Meaning                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `--out`                                                                                                                 | required                     | File to write                                                                                               |
| `--force`                                                                                                               | `false`                      | Overwrite `--out`                                                                                           |
| `--keyRelease.type`                                                                                                     | `passphrase`                 | How the signer unlocks the bundle. Only `passphrase` today, read from `REMOTE_SIGNER_PASSPHRASE`.           |
| `--store.type`                                                                                                          |                              | `file`, `dynamodb` or `memory`                                                                              |
| `--store.dir`                                                                                                           |                              | Directory on the signer machine, with `--store.type file`                                                   |
| `--store.region`, `--store.slashingTable`, `--store.historyTable`, `--store.accessKeyId`, `--store.secretAccessKeyFile` | required with `dynamodb`     | [DynamoDB store](./dynamodb-store.md). Two tables, never one. The secret is read from a file with one line. |
| `--store.endpoint`                                                                                                      | the Region's public endpoint | `https://host[:port]` of another endpoint                                                                   |
| `--store.ca`                                                                                                            | the roots built into Node.js | PEM file of the root certificates trusted for the endpoint                                                  |
| `--store.sessionTokenFile`                                                                                              |                              | File with the session token of temporary credentials                                                        |
| `--api.generateTokens`                                                                                                  | `false`                      | Create and print one token per role                                                                         |

Plus the key, network and API flags of plaintext mode (not `--dataDir`). Here `--network` has no default: a bundle only contains a network if you name one.

## `dynamodb table-json`, `meta-json`, `policy-json`

Print JSON for the AWS CLI that prepares a [DynamoDB store](./dynamodb-store.md). They connect to nothing.

| Command       | Flags                                                                                      | Prints input of                              |
| ------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------- |
| `table-json`  | One of `--slashingTable`, `--historyTable`: one table definition per run                   | `aws dynamodb create-table --cli-input-json` |
| `meta-json`   | `--slashingTable`, and one of `--network`, `--genesisValidatorsRoot`, `--genesisStateFile` | `aws dynamodb put-item --cli-input-json`     |
| `policy-json` | `--region`, `--account`, `--slashingTable`, `--historyTable`, `--no-pruneHistory`          | `aws iam put-user-policy --policy-document`  |

## `bundle inspect <bundle>`

Prints the unlock method and the sizes of the encrypted parts as JSON.
