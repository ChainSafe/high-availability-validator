# Troubleshooting

## The signer does not start

Start failures print one line starting with `✖` and exit 1.

| Message                                                                                                 | Cause and fix                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `The API has no TLS and no bearer tokens: bind it to a loopback address or pass --dangerously-insecure` | `--host` is not loopback and the API is not secured. Configure TLS and tokens ([Securing the API](./security.md)), or accept the risk on a test network with the flag. The message names what is missing. |
| `--bundle, --importKeystores or --keystoresDir is required`                                             | No key source given                                                                                                                                                                                       |
| `--dataDir is required without --bundle`                                                                | Plaintext mode needs a data directory                                                                                                                                                                     |
| `--bundle cannot be combined with …`                                                                    | A bundle carries those settings itself. Remove the flags, or create a new bundle.                                                                                                                         |
| `No keystores found in …`                                                                               | The path has no `*.json` keystores                                                                                                                                                                        |
| `No password file in … for keystore …`                                                                  | `--secretsDir` has no file for that keystore. See the naming table in [Plaintext mode](./plaintext-mode.md).                                                                                              |
| `Key N: keystore decryption failed`                                                                     | Wrong password for the N-th keystore, counted from 0: `--importKeystores` files in path order, then `--keystoresDir` files                                                                                |
| `Key 0x… is configured more than once`                                                                  | The same key is in two keystores or two bundles                                                                                                                                                           |
| `Password file … contains multiple lines`                                                               | The password file must hold exactly one line                                                                                                                                                              |
| `Token file … must hold one base64url token of at least 43 characters`                                  | See token creation in [Securing the API](./security.md)                                                                                                                                                   |
| `--genesisStateFile, or --genesisValidatorsRoot and --genesisTime, is required with --paramsFile`       | A custom network needs its genesis values                                                                                                                                                                 |
| `Store meta is bound to a different genesisValidatorsRoot`                                              | The data directory belongs to another network. Use the right directory; do not delete this one if its keys are still active.                                                                              |
| `Bundle passphrase is not set (environment variable REMOTE_SIGNER_PASSPHRASE)`                          | Export the passphrase before `start` or `bundle create`                                                                                                                                                   |
| `Bundle …: Bundle decryption failed: wrong key or modified bundle`                                      | Wrong passphrase, or the file was changed or damaged                                                                                                                                                      |
| `Bundles disagree on the … field`                                                                       | Two bundles carry different values for a setting that must be the same                                                                                                                                    |
| `No bundle has a network field` (or `store`, or `keys`)                                                 | The bundles together are incomplete                                                                                                                                                                       |
| `Bundle payload interchange is not supported yet`                                                       | Slashing protection import is not built                                                                                                                                                                   |
| `Data directory … is in use by another signer (pid … on …)`                                             | Another signer is running on this directory. One signer per directory. If that signer was just killed, start again in a few seconds.                                                                      |
| `Store type memory loses slashing protection at every restart`                                          | The bundle uses the memory store. Tests only; pass `--dangerously-insecure` or create a bundle with `--store.type file`.                                                                                  |
| `EADDRINUSE`                                                                                            | The port is taken                                                                                                                                                                                         |

## The validator client cannot sign

| Symptom                                                         | Check                                                                                                                                                                                         |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connection refused                                              | Signer running? Right host and port? The default bind is `127.0.0.1`, unreachable from other machines and from other containers.                                                              |
| TLS errors                                                      | The client must trust the certificate's CA, and the name it connects to must be in the certificate. Plain `http://` to an HTTPS signer fails.                                                 |
| `401`                                                           | No or wrong token. Lodestar's validator client cannot send one yet.                                                                                                                           |
| `403`                                                           | The token's role does not allow that message. Voluntary exits need `admin`.                                                                                                                   |
| `404`                                                           | The signer does not hold that key. Compare with `GET /api/v1/eth2/publicKeys`.                                                                                                                |
| `400` with `fork` or `genesis` in the message                   | The two sides are on different networks or forks. Same `--network` / params on both; same software generation.                                                                                |
| `412` on every attestation                                      | Another validator client is signing with the same keys through this signer, or these keys signed earlier with different data. Stop and investigate before anything else.                      |
| `412` `EARLY_SIGNING_ATTEMPT`                                   | The message is for a slot that has not started on the signer's clock. Check both machines' clocks.                                                                                            |
| `400` with `is not in canonical form` or `has an unknown field` | The client sent a message the signer will not interpret: a number as hex, a negative or fractional number, or a field the signer does not know. Report it with the client's name and version. |
| `500` `STORE_UNAVAILABLE`                                       | The store could not be read or written in time. The signer's log has the cause: full disk, permissions, a missing volume, or a disk too slow for the load.                                    |
| `500` `STORE_CORRUPTED`                                         | That key's record is damaged or was changed behind the signer's back. See [Slashing protection](./slashing-protection.md). Do not delete the record to make the error go away.                |
| Connection closed by the signer                                 | The request took longer than the limits in [Securing the API](./security.md), or 768 connections were already open.                                                                           |

## The signer stopped by itself

`Slashing store was taken over by another signer, stopping` followed by exit 1: a second signer claimed this data directory, or `owner.lock` in it was removed or changed. Find out who before restarting; two signers on one directory is how validators get slashed.

## Things that are not errors

- Three warnings at start in the quick-start setup (plaintext mode, plain HTTP, no tokens).

## Reporting a problem

Include the signer's log at `--logLevel debug` and the output of `/healthcheck`. Logs contain public keys and message types, never secret keys, passwords or tokens.
