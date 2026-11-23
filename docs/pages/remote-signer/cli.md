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

| Flag                                               | Default                               | Meaning                                                                                           |
| -------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `--out`                                            | required                              | File to write                                                                                     |
| `--force`                                          | `false`                               | Overwrite `--out`                                                                                 |
| `--keyRelease.type`                                | `passphrase`                          | How the signer unlocks the bundle. Only `passphrase` today, read from `REMOTE_SIGNER_PASSPHRASE`. |
| `--store.type`                                     |                                       | `file`, `postgres` or `memory`                                                                    |
| `--store.dir`                                      |                                       | Directory on the signer machine, with `--store.type file`                                         |
| `--store.host`, `--store.database`, `--store.user` | required with `postgres`              | [PostgreSQL store](./postgres-store.md)                                                           |
| `--store.port`                                     | `5432`                                |                                                                                                   |
| `--store.passwordFile`                             | required with `postgres`              | File with the role's password on one line                                                         |
| `--store.tls.ca`                                   |                                       | PEM file of the CAs trusted for the server. Turns TLS on.                                         |
| `--store.tls.serverName`                           | the host                              | Name or IP address the server certificate must be valid for                                       |
| `--store.slashingTable`, `--store.historyTable`    | `slashing_records`, `signing_history` |                                                                                                   |
| `--api.generateTokens`                             | `false`                               | Create and print one token per role                                                               |

Plus the key, network and API flags of plaintext mode (not `--dataDir`). Here `--network` has no default: a bundle only contains a network if you name one.

## `postgres init-sql`

Prints the SQL that prepares a [PostgreSQL store](./postgres-store.md). Connects to nothing.

| Flag                                                         | Default                               | Meaning                             |
| ------------------------------------------------------------ | ------------------------------------- | ----------------------------------- |
| `--role`                                                     | required                              | Database role the signer logs in as |
| `--network`, `--genesisValidatorsRoot`, `--genesisStateFile` | exactly one                           | Network the store is bound to       |
| `--slashingTable`, `--historyTable`                          | `slashing_records`, `signing_history` |                                     |

## `postgres scram-verifier`

Writes the SCRAM-SHA-256 verifier of a password, for `CREATE ROLE ... PASSWORD '<verifier>'`.

| Flag             | Default  | Meaning                            |
| ---------------- | -------- | ---------------------------------- |
| `--passwordFile` | required | File with the password on one line |
| `--out`          | required | File to write, mode 0600           |
| `--force`        | `false`  | Overwrite `--out`                  |
| `--iterations`   | `4096`   | SCRAM iteration count              |

## `bundle inspect <bundle>`

Prints the unlock method and the sizes of the encrypted parts as JSON.
