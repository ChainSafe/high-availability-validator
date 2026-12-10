# Remote signer configuration audit

Source: `packages/remote-signer` at `6fb4139` (`feat/kms-key-release`). Analysis only, no code changed.

How to use: every row has an ID. Write in the **Comments** column, or add longer notes under "Notes" at the end, quoting the ID.

Column meaning:

- **CLI flag**: the flag that sets it today. `—` means none exists.
- **Source today**: where the running signer actually takes the value from.
- **Reason today**: the justification the code or spec gives. "None stated" means I found none.
- **Suggested**: my proposal for the refactor. `CLI` = plain `start` flag. `config bundle` = bundle without keys. `keys bundle` = bundle with only key material.
- **Verdict**: for you to fill: keep / move / drop.

Terms: "trusted host" is `--tee none`. "Nitro" is `--tee nitro`, where flags pass through the parent instance.

## A. Launch settings (already CLI)

| ID | Variable | CLI flag | Default | Source today | Reason today | Suggested | Verdict | Comments |
|---|---|---|---|---|---|---|---|---|
| A1 | TEE platform | `--tee` | `none` | CLI | Selects the code path | CLI | | |
| A2 | Bundle location | `--bundle` (repeatable) | — | CLI; path or `file://` only | — | CLI | | |
| A3 | API bind address | `--host` | `127.0.0.1` | CLI | — | CLI | | |
| A4 | API port | `--port` | `9000` | CLI | — | CLI | | |
| A5 | Metrics on/off | `--metrics` | `false` | CLI | — | CLI | | |
| A6 | Metrics port | `--metrics.port` | `8008` | CLI | — | CLI | | |
| A7 | Metrics address | `--metrics.address` | `127.0.0.1` | CLI | — | CLI | | |
| A8 | Log level | `--logLevel` | `info` | CLI | — | CLI | | |
| A9 | Signing history on/off | `--history` | `true` | CLI | — | CLI | | |
| A10 | History retention (days) | `--history.retention` | `0` | CLI | — | CLI | | |
| A11 | Insecure override | `--dangerously-insecure` | `false` | CLI; trusted host only | Allows no TLS/tokens off loopback, and a `memory` store | CLI | | |
| A12 | Data directory | `--dataDir` | required in plaintext mode | CLI; refused with `--bundle` | Bundle carries `store` instead | CLI | | |

## B. Signer settings (bundle payload today)

On a trusted host without `--bundle`, these come from the flags shown. With `--bundle`, the flags are refused and the value must be inside the encrypted bundle. On Nitro, the bundle is the only way.

| ID | Variable | CLI flag | Secret | Required / default | Source today | Reason today | Suggested | Verdict | Comments |
|---|---|---|---|---|---|---|---|---|---|
| B1 | Network name | `--network` | No | Plaintext: `mainnet`. Bundle: required | Bundle `network.chainConfig` | Nitro parent could change a flag | CLI. A wrong network yields signatures that are invalid on the real chain | | |
| B2 | Custom chain params | `--paramsFile` | No | Optional | Bundle `network.chainConfig` | Same as B1 | CLI | | |
| B3 | Genesis validators root | `--genesisValidatorsRoot` | No | Derived from network unless given | Bundle `network` | Same as B1 | CLI | | |
| B4 | Genesis time | `--genesisTime` | No | Derived from network unless given | Bundle `network` | Same as B1 | CLI | | |
| B5 | Genesis state file | `--genesisStateFile` | No | Optional; first 40 bytes used | Bundle `network` (derived at create) | Same as B1 | CLI | | |
| B6 | Store type | `--store.type` (`bundle create` only) | No | Required | Bundle `store.type` | Slashing protection lives in the store; parent could point at an empty one | CLI on trusted host. Config bundle on Nitro | | |
| B7 | Store directory | `--store.dir` (`bundle create`), `--dataDir` (plaintext) | No | Required for `file` | Bundle `store.dir` | Same as B6 | CLI on trusted host. Config bundle on Nitro | | |
| B8 | TLS certificate | `--api.tls.cert` | No | Required on Nitro; else optional | Bundle `api.tls.cert` | Paired with the key | CLI path on trusted host. Config bundle on Nitro | | |
| B9 | TLS private key | `--api.tls.key` | Yes | Required on Nitro; else optional | Bundle `api.tls.key` | Secret | CLI path on trusted host. Keys bundle (or own bundle) on Nitro | | |
| B10 | Signing token hashes | `--api.token.signing` (file holds the token) | Hash: no. Token: yes | Required on Nitro; else optional | Bundle `api.auth.signing` | Whoever sets the hash can call the signing API | CLI on trusted host. Config bundle on Nitro | | |
| B11 | Admin token hashes | `--api.token.admin` | Hash: no. Token: yes | Optional | Bundle `api.auth.admin` | Same as B10 | Same as B10 | | |
| B12 | Generate tokens | `--api.generateTokens` (`bundle create` only) | Prints tokens once | `false` | Bundle `api.auth` | Convenience | Keep on whichever command writes the hashes | | |
| B13 | Clock sources | `--clock.sources` (`bundle create` only) | No | Optional. Trusted host: system clock. Nitro: 6 built-in NTS operators | Bundle `clock.sources` | Parent controls enclave time | CLI, keep built-in default | | |
| B14 | Keystore files | `--importKeystores` / `--keystore` | Yes (encrypted) | One key source required | Bundle `keys[].keystore` | Key material | Keys bundle | | |
| B15 | Keystore password (shared) | `--importKeystoresPassword` / `--passphraseFile` | Yes | Required with B14 | Bundle `keys[].password` | Key material | Keys bundle | | |
| B16 | Keystore directory | `--keystoresDir` | Yes (encrypted) | With B17 | Bundle `keys[].keystore` | Key material | Keys bundle | | |
| B17 | Per-keystore passwords | `--secretsDir` | Yes | With B16 | Bundle `keys[].password` | Key material | Keys bundle | | |
| B18 | Interchange import | — | No | Any non-null value refuses to start | Bundle `interchange` | Not built | Drop the field until built | | |

## C. Bundle creation (`bundle create`)

| ID | Variable | CLI flag | Default | Reason today | Suggested | Verdict | Comments |
|---|---|---|---|---|---|---|---|
| C1 | Output file | `--out` | required | Written mode 0600 | Keep | | |
| C2 | Overwrite | `--force` | `false` | — | Keep | | |
| C3 | Key release type | `--keyRelease.type` | `aws-kms` if C4 given, else `passphrase` | — | Drop; derive from C4 | | |
| C4 | KMS public key file | `--keyRelease.publicKey` | — | Output of `aws kms get-public-key`; allows offline wrap | Keep | | |
| C5 | Bundle passphrase | — (env `REMOTE_SIGNER_PASSPHRASE`) | required for `passphrase` | Keeps it out of argv | Keep env; consider a file flag too | | |

## D. Nitro launcher (`start --tee nitro`)

| ID | Variable | CLI flag | Default | Reason today | Suggested | Verdict | Comments |
|---|---|---|---|---|---|---|---|
| D1 | Enclave image | `--nitro.eif` | required | — | CLI | | |
| D2 | Enclave CID | `--nitro.cid` | `16` | — | CLI | | |
| D3 | Enclave memory (MiB) | `--nitro.memory` | `2048` | — | CLI | | |
| D4 | Enclave vCPUs | `--nitro.cpus` | `2` | — | CLI | | |
| D5 | Credential source | `--nitro.credentials` | `imds` (`none` skips) | Enclave has no IMDS access | CLI | | |
| D6 | Probe mode | `--probe` (hidden) | off | Diagnostics | CLI | | |

## E. Environment variables

| ID | Variable | Read by | Secret | Reason today | Suggested | Verdict | Comments |
|---|---|---|---|---|---|---|---|
| E1 | `REMOTE_SIGNER_PASSPHRASE` | `bundle create`; `start --tee none --bundle` | Yes | Unwraps a `passphrase` bundle. Erased from env after use | Keep | | |
| E2 | `AWS_ACCESS_KEY_ID` | `start --tee none --bundle` | Yes | KMS `Decrypt` on a trusted host. Read by our code, not the SDK chain | Use the SDK default chain on a trusted host | | |
| E3 | `AWS_SECRET_ACCESS_KEY` | Same as E2 | Yes | Same | Same | | |
| E4 | `AWS_SESSION_TOKEN` | Same as E2 | Yes | Same | Same | | |
| E5 | `LODESTAR_PRESET` | `@lodestar/params` at import | No | Not ours; undocumented | Document | | |

## F. Values with no flag (derived, fetched or generated)

| ID | Variable | Origin | Secret | Reaches signer via | Reason today | Suggested | Verdict | Comments |
|---|---|---|---|---|---|---|---|---|
| F1 | KMS key ARN | `KeyId` in the public-key file (C4) | No | Bundle header | Names the key to `Decrypt` with | Keep | | |
| F2 | KMS region and endpoint | Derived from F1 | No | Code | Fixed to `kms.<region>.amazonaws.com`, `aws` partition only | Keep; decide on other partitions | | |
| F3 | Nitro AWS credentials | Parent IMDSv2 instance role | Yes | Launch config over vsock | One read, no refresh; expiry not enforced | Keep; fine while KMS is boot-only | | |
| F4 | Bundle data key | Random at `bundle create` | Yes | Wrapped in the bundle | Envelope encryption | Keep | | |
| F5 | scrypt parameters and salt | Generated; `logN` 17 | No | Bundle header | — | Keep | | |
| F6 | Ephemeral RSA-2048 key | Generated in the enclave per `Decrypt` | Yes | Never leaves the process | Nitro attested `Decrypt` | Keep | | |
| F7 | Store credentials | — | Yes | Spec only: inside bundle `store` | Not built | Decide with networked stores | | |

## G. Rules and refusals

These are the constraints I expect you want to challenge. "Reason today" is the stated justification.

| ID | Rule | Applies | Reason today | My take | Verdict | Comments |
|---|---|---|---|---|---|---|
| G1 | `--bundle` cannot be combined with any section B flag or `--dataDir` | Everywhere | "Takes its settings from `--bundle`" | No security value on a trusted host. Blocks keys-in-bundle plus config-on-CLI | | |
| G2 | Only one `aws-kms` bundle per start; no mixing with `passphrase` | Everywhere | Anyone with the public key can make a bundle, so a second bundle could be the parent's | Only meaningful on Nitro. It is the rule that blocks a separate config bundle and keys bundle | | |
| G3 | All bundles must carry identical non-key fields | Everywhere | Avoids silent override | Replace with: each field comes from exactly one source | | |
| G4 | `network`, `store`, `keys` must all be in the bundle set | With `--bundle` | Bundle is the only trusted input | Follows from G1; goes away if CLI can supply them | | |
| G5 | Nitro requires TLS and bearer tokens | Nitro | API is reachable through the parent | Reasonable | | |
| G6 | No TLS/tokens off loopback needs `--dangerously-insecure` | Trusted host | — | Reasonable | | |
| G7 | `memory` store needs `--dangerously-insecure`; refused on Nitro | Everywhere | No slashing protection across restarts | Reasonable | | |
| G8 | `file` store refused on Nitro | Nitro | Enclave has no disk | Correct, but with G7 no store works on Nitro today, so the signer cannot finish booting there | | |
| G9 | `passphrase` bundle refused on Nitro | Nitro | Parent would see the passphrase | Reasonable | | |
| G10 | Unknown field anywhere in a bundle or launch config refuses to start | Everywhere | Strict parsing | Fine | | |
| G11 | KMS client ignores AWS env vars and `~/.aws` files | Everywhere | Prevents endpoint redirection | Unneeded on a trusted host | | |
| G12 | Passphrase and AWS env vars are deleted from `process.env` after use | Trusted host | Limits exposure to child processes | Low value | | |
| G13 | `bundle create` accepts partial bundles | — | Meant for multi-bundle use | Conflicts with G2 for `aws-kms`: an incomplete bundle fails only at boot | | |
| G14 | `s3://` and `awssm://` bundle locations refused | Everywhere | Not built | Decide if wanted | | |

## H. Hard-coded values

| ID | Value | Setting | Suggested | Verdict | Comments |
|---|---|---|---|---|---|
| H1 | vsock ports | 5000 config, 5001 proxy, 5002 log | Keep fixed | | |
| H2 | IMDS | `169.254.169.254`, 5 s timeout, token TTL 60 s | Keep fixed | | |
| H3 | KMS client | 10 s connect, 30 s request, 3 attempts | Keep fixed | | |
| H4 | Default NTS operators | 6 built in | Keep, with B13 as override | | |
| H5 | Clock tuning | 500 ppm drift, 5 start attempts, 2 s apart | Keep fixed | | |
| H6 | Enclave start / stop | 120 s start timeout, 30 s stop grace | Keep fixed | | |
| H7 | API limits | 768 connections, 1 MiB body, 5 s drain | Keep fixed | | |
| H8 | Bundle limits | 64 bundles, 64 MiB each | Keep fixed | | |

## I. Specified but not built

| ID | Item | Where specified | Verdict | Comments |
|---|---|---|---|---|
| I1 | `bundle tls` command | Spec 06 | | |
| I2 | `history export` command | Spec 06 | | |
| I3 | `s3://`, `awssm://` bundle sources | Spec 04 | | |
| I4 | Networked stores (postgres, s3, dynamodb) in the app | Spec 04; backends exist in `packages/signer` | | |
| I5 | GCP and Azure key release | Spec 04 | | |

## J. Prior findings, verified at `6fb4139`

Paths are relative to `packages/remote-signer/`.

| ID | Finding | Result | Evidence | Nuance | Comments |
|---|---|---|---|---|---|
| J1 | Payload fields are `network`, `store`, `api`, `clock`, `keys`, `interchange` | Confirmed | `src/bundle/payload.ts:22,211-221` | `api` defaults to `{}`, `clock` is optional, non-null `interchange` refuses (`payload.ts:52`). On Nitro `api.tls` and `api.auth` are required (`src/node/signerNode.ts:196`) | |
| J2 | Payload flags and `--bundle` are mutually exclusive | Confirmed | `src/cli/cmds/start.ts:154-159,206-211,224` | `--dataDir` is excluded too. `--tee none --bundle` is allowed with either release type | |
| J3 | One `aws-kms` bundle per start | Confirmed | `src/bundle/index.ts:103-112` | Applies on a trusted host too, and to a mix with `passphrase`. Refuses before any KMS call | |
| J4 | Offline wrap through `--keyRelease.publicKey` | Confirmed | `src/bundle/awsKmsOffline.ts:39-93`, `src/bundle/awsKms.ts:59,134` | `KeyId` must be a full key ARN in the `aws` partition. `KeySpec`, `KeyUsage`, `EncryptionAlgorithms` checked only if present | |
| J5 | Nitro credentials from IMDSv2; trusted host from env | Confirmed | `src/cli/tee.ts:58-63`, `src/forwarder/imds.ts`, `src/cli/cmds/start.ts:219` | One read, no refresh, expiry logged but not enforced. `--nitro.credentials none` and `--probe` skip it | |
| J6 | Bootstrap credentials are distinct from future store credentials | Confirmed | `src/bundle/types.ts:31` | `StorePayload` is only `memory` or `file`. Store credentials exist in specs only (04, 05a) | |
| J7 | `REMOTE_SIGNER_PASSPHRASE` and keystore password files are distinct | Confirmed | `src/bundle/keyRelease.ts:27,148`, `src/keys.ts` | Passphrase wraps and unwraps the bundle, trusted host only. Keystore passwords travel inside the payload next to each keystore | |

## K. Smaller findings

| ID | Finding | Where | Impact | Verdict | Comments |
|---|---|---|---|---|---|
| K1 | `nitro-cli run-enclave` inherits `REMOTE_SIGNER_PASSPHRASE`; the forwarder deletes it only after launch | `src/cli/cmds/start.ts:187` | Low: the enclave cannot use a passphrase | | |
| K2 | Spec says "the three flags are refused with `passphrase`"; only `--keyRelease.publicKey` exists | `specs/remote-signer/06-cli-api.md` | Doc drift | | |
| K3 | Spec `LaunchConfig` shows `api.host`; the wire format has only `api.port` | `specs/remote-signer/06-cli-api.md`, `src/forwarder/protocol.ts` | Doc drift | | |
| K4 | Spec mentions `--tee mock`; it exists only in tests | `specs/remote-signer/06-cli-api.md` | Doc drift | | |
| K5 | `@aws-sdk/client-dynamodb` is a dependency but is not imported in `src` | `package.json` | Dead dependency | | |
| K6 | `--history.retention` and port ranges are validated only by the enclave's launch-config parser, not on `--tee none` | `src/forwarder/launchConfig.ts` | A negative retention is accepted on a trusted host | | |
| K7 | Plaintext `start` has no flag for clock sources or store type; the store is always `file` at `--dataDir` | `src/cli/payloadArgs.ts`, `src/cli/cmds/start.ts` | Feature gap between the two modes | | |
| K8 | Root `TODO.md` does not exist on this branch; only `specs/remote-signer/TODO.md` | Branch state | `AGENTS.md` on main names the root file as the single tracker | | |

## L. Launch config on the wire (forwarder to enclave)

Sent once over vsock port 5000 at boot. The enclave treats it as hostile: unknown fields refuse, and credential values are never echoed.

| ID | Field | Set from | Limit | Comments |
|---|---|---|---|---|
| L1 | `tee` | `--tee` | Must equal the enclave's own `--tee` | |
| L2 | `bundleUris` | `--bundle` | At most 64, each at most 2048 characters | |
| L3 | `files[{uri, bytes}]` | Bundle file contents (ciphertext, base64) | 64 MiB each | |
| L4 | `api.port` | `--port` | Not 0 | |
| L5 | `metrics.enabled`, `metrics.port` | `--metrics`, `--metrics.port` | Port differs from `api.port` | |
| L6 | `logLevel` | `--logLevel` | | |
| L7 | `history.enabled`, `history.retentionDays` | `--history`, `--history.retention` | Range-checked here | |
| L8 | `credentials` (optional) | IMDS (F3) | All three strings required when present | |

Not sent: `--host` and `--metrics.address` (the forwarder owns the listening addresses), and the `--nitro.*` flags.

## Notes

<!-- Longer comments here. Quote the row ID. -->

