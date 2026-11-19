# Plaintext mode

Keys and settings come from files and flags, the way a lodestar validator takes them. Nothing is encrypted by the signer: whoever can read the machine's disk can read the keys.

It is the mode you get when you do not pass `--bundle`.

```bash
remote-signer start \
  --network hoodi \
  --importKeystores ./keystores \
  --importKeystoresPassword ./password.txt \
  --dataDir ./signer-data
```

## Keys

Two ways, which can be combined.

### One password for all keystores

| Flag                        | Value                                                                                                                            |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `--importKeystores`         | A keystore file or a directory. Repeatable. Directories are searched recursively for `*.json`; `deposit_data-*.json` is skipped. |
| `--importKeystoresPassword` | A file with the password. Trailing newlines are dropped; more than one line is refused.                                          |

Same names and lookup as lodestar's validator. Differences: there is no password prompt, and keystores are read from where they are at every start; nothing is copied into `--dataDir`.

### One password per keystore

| Flag             | Value                       |
| ---------------- | --------------------------- |
| `--keystoresDir` | Directory of keystores      |
| `--secretsDir`   | Directory of password files |

| Keystore file                                      | Password file looked for in `--secretsDir` |
| -------------------------------------------------- | ------------------------------------------ |
| `<pubkey>/voting-keystore.json` (lodestar, Nimbus) | `<pubkey>`                                 |
| `<name>.json` (Teku, Web3Signer)                   | `<name>.txt`, then `<name>`                |

A keystore without a password file stops the start.

The same key given twice stops the start.

## Network

| Flag                                       | Value                                                                                  |
| ------------------------------------------ | -------------------------------------------------------------------------------------- |
| `--network`                                | `mainnet` (default), `hoodi`, `sepolia`, `gnosis`, `chiado`, `ephemery`, `plataberget` |
| `--paramsFile`                             | Chain config YAML of a custom network                                                  |
| `--genesisStateFile`                       | SSZ genesis state of a custom network                                                  |
| `--genesisValidatorsRoot`, `--genesisTime` | Instead of, or overriding, the genesis state file                                      |

A custom network needs `--paramsFile` plus either `--genesisStateFile` or both genesis values. With `--network` and `--paramsFile` together, the file overrides the named network's values.

The signer refuses to sign for any other network, and refuses to start on a data directory that was created for another network.

A devnet with a non-mainnet preset needs the environment variable `LODESTAR_PRESET`, for example `LODESTAR_PRESET=minimal`.

## Data directory

`--dataDir` is required. It holds:

| Path                  | Content                                                                       |
| --------------------- | ----------------------------------------------------------------------------- |
| `<dataDir>/slashing/` | Slashing protection records                                                   |
| `<dataDir>/history/`  | Log of everything signed, as EIP-3076 files. Turn off with `--history false`. |

One signer per directory. See [Slashing protection](./slashing-protection.md).

## API settings

| Flag                                       | Value                                                              |
| ------------------------------------------ | ------------------------------------------------------------------ |
| `--host`, `--port`                         | Bind address and port. Default `127.0.0.1:9000`.                   |
| `--api.tls.cert`, `--api.tls.key`          | PEM certificate chain and unencrypted PKCS#8 key. Both or neither. |
| `--api.token.signing`, `--api.token.admin` | A file holding one bearer token. Repeatable.                       |

See [Securing the API](./security.md).

## Limits

- `--bundle` cannot be combined with any flag on this page except `--host` and `--port`.
- Plaintext mode will not be available inside a TEE.
