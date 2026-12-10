# 09 — Implementation (MVP, no TEE)

What `@chainsafe/remote-signer` is today: a signer that runs as a plain process (`--tee none`). TEE platforms attach at the seams marked below; nothing else changes.

## Packages

| Package | Role |
| --- | --- |
| `@lodestar/clock` | `Clock`, `SystemClock`, `QuorumClock`, `NtsTimeSource` (08) |
| `@lodestar/signer` | `Signer`: keys, slashing protection, signing, stores, history (02, 03). No network server, no secrets handling. |
| `@chainsafe/remote-signer` | The application: CLI, bundle, platform, API server, metrics, lifecycle (04, 05, 06) |

## Modules of `@chainsafe/remote-signer`

| Path | Responsibility | Spec |
| --- | --- | --- |
| `cli/cli.ts`, `cli/run.ts` | yargs setup, executable | 06 |
| `cli/cmds/start.ts` | Flags → `LaunchConfig` + `SignerConfig`; signals | 06 |
| `cli/cmds/bundle.ts` | `bundle create`, `bundle inspect` | 04, 06 |
| `cli/cmds/dynamodb.ts` | `dynamodb meta-json`; AWS resources and IAM are owned by Terraform | 06 |
| `cli/payloadArgs.ts` | Flags that describe payload content, shared by `start` (plaintext mode) and `bundle create` | 06 |
| `bundle/envelope.ts` | AES-256-GCM seal / open, bundle file parsing | 04 |
| `bundle/keyRelease.ts` | `KeyRelease`, `passphrase`, selection by header type + `--tee` | 04 |
| `bundle/secretSource.ts` | `SecretSource`, `file://` | 04 |
| `bundle/payload.ts` | Payload validation, multi-bundle merge | 04 |
| `keys.ts` | Keystore lookup and decryption | 04 |
| `network.ts` | Config `network` → chain config and genesis values | 04 |
| `platform/interface.ts` | `TeePlatform`, `Listener` | 05 |
| `platform/none.ts` | TCP `listen` / `dial` | 05 |
| `platform/forwarded.ts` | `listen` / `dial` / `dialDatagram` through a forwarder: channel listeners, `CONNECT` and `UDP` handshakes | 05 |
| `platform/nitro.ts` | vsock channel and NSM attestation from `@lodestar/native-nitro` | 05, 05a |
| `cli/tee.ts` | `Tee`: what `start` and `enclave` do for one platform behind a forwarder; `nitro` | 05 |
| `test/utils/mock/` | Test only: unix-socket channel, child-process launcher, `mock` platform, and the executable with `--tee mock` added | 05 |
| `forwarder/protocol.ts` | Ports, frame and request line encoding, `STOP`, bounded reads | 05 |
| `forwarder/datagram.ts` | Datagrams framed on a stream; connected UDP socket | 05 |
| `test/probe/probe.ts`, `test/probe/enclaveProbe.ts` (outside `src/`) | Hardware probe: diagnostics in place of the signer | 05a |
| `forwarder/channel.ts` | Signer ↔ forwarder transport: `UnixChannel`, `VsockChannel` | 05 |
| `forwarder/forwarder.ts` | The forwarder: launch config, log, stop request, outbound TCP and UDP, inbound TCP | 05 |
| `forwarder/imds.ts` | Forwarder reads the instance-role credentials (IMDSv2) for `LaunchConfig` | 05a |
| `forwarder/launcher.ts` | Starts and watches the signer: `nitro-cli` | 05, 05a |
| `forwarder/launchConfig.ts` | Signer-side validation of `LaunchConfig`; bundles sent by the forwarder | 06 |
| `cli/cmds/enclave.ts` | Hidden entry point of a forwarded signer | 05, 06 |
| `cli/startForwarder.ts`, `cli/runNode.ts` | `start --tee nitro`; signals and exit codes of a node | 06 |
| `platform/serve.ts` | Feeds listener connections into an HTTP(S) server; drain on close | 05, 06 |
| `platform/transport.ts` | HTTPS and HTTP agents whose connections are `platform.dial`, for cloud client libraries | 05, N-doc §9 |
| `api/server.ts` | fastify routes, error mapping, TLS | 06 |
| `api/auth.ts` | Bearer tokens → roles | 06 |
| `api/signMessage.ts` | Web3Signer sign message → one `Signer` method call | 02, 06 |
| `metrics/` | prom-client registry, store instrumentation, metrics server | 06 |
| `node/stores.ts` | Config `store` → `ISlashingStore` + `IHistoryStore`; `init` and `release` per backend | 03 |
| `node/dynamodb.ts`, `node/dynamodbEndpoint.ts` | `dynamodb` store: AWS client on the platform, boot checks, table definition, `meta` item, IAM policy | 03, 06 |
| `node/clock.ts` | Platform and bundle `clock` → `SystemClock` or `QuorumClock` on NTS sources; default time sources | 08 |
| `node/signerNode.ts` | Boot sequence and lifecycle | 06 |

## Two inputs, one config

```mermaid
graph LR
  B["--bundle (encrypted)"] --> L["loadBundles: fetch, unwrap, decrypt, validate, merge"]
  P["plaintext flags and files"] --> F["payloadFromArgs + validate"]
  L --> C["SignerConfig"]
  F --> C
  C --> N["SignerNode.init"]
  FL["other flags"] --> LC["LaunchConfig (untrusted)"] --> N
```

- `SignerConfig` = `{network, store, api: {tls?, auth?}, keys}`. Everything security-relevant.
- `LaunchConfig` = `{tee, api host/port, metrics, history, dangerouslyInsecure}`. Nothing in it can weaken a TEE deployment: TLS and tokens are mandatory there whatever it says.
- Plaintext mode and a bundle built from the same flags give the same `SignerConfig`.

## Boot (`SignerNode.init`)

```mermaid
sequenceDiagram
  participant CLI as start
  participant N as SignerNode
  participant S as Signer
  participant P as TeePlatform
  CLI->>N: init(launch, config)
  N->>N: assertExposureAllowed (TLS / tokens / loopback)
  N->>N: createStores, stores.init (meta, or the store's boot checks)
  N->>S: Signer.init(network, store, history, clock)
  N->>N: resolveKeys (decrypt keystores)
  N->>S: addKey per key, zero the buffer, refuse duplicates
  N->>N: createApiServer (fastify, never listens)
  N->>P: listen(metrics port) → serve
  N->>P: listen(API port) → serve
  N-->>CLI: Ready
```

Any failure rejects, closes what was opened, and the process exits 1. `close()`: stop accepting, wait ≤ 5 s for messages in flight, destroy connections, `signer.close()` (flushes history).

## Sign path

```mermaid
sequenceDiagram
  participant VC as Validator client
  participant A as API server
  participant M as signMessage
  participant S as Signer
  participant D as Slashing store
  VC->>A: POST /api/v1/eth2/sign/{pubkey}
  A->>A: bearer token → roles (401)
  A->>M: parse: type, canonical scalars, fromJson (400)
  A->>A: role for the type (403)
  A->>S: sign<Type>(pubkey, message, forkInfo, signingRoot)
  S->>D: compare-and-swap (slashable types only)
  S-->>A: signature or SignerError
  A-->>VC: 200 / 4xx / 5xx
```

- The API never computes a domain or a signing root, and never decides whether a message is slashable. `Signer` does.
- The API does decide: who may send which type, and whether the JSON is a well-formed message of that type.
- Scalars: lodestar's `fromJson` decodes `"-1"`, `"12abc"` and `1.5`. The API refuses every scalar that is not 0x-hex, an unsigned decimal string without leading zeros, an unsigned safe integer or a boolean.

## Where the TEE attaches

| Seam | Today | With a TEE |
| --- | --- | --- |
| `TeePlatform.listen` / `dial` / `dialDatagram` | TCP and UDP sockets (`NonePlatform`) | Streams and framed datagrams through the forwarder (05, 05a). Built; run end to end with `mock`. The clock's time sources use both. |
| `TeePlatform.attest` | Throws | Attestation document |
| `KeyRelease` | `passphrase` | `aws-kms-nitro`, `gcp-kms`, `azure-skr` (04) |
| `SecretSource` | `file://` | `s3://`, `awssm://`; on Nitro, bytes passed in `LaunchConfig.files` |
| `Clock` | `SystemClock`; `QuorumClock` when the bundle has `clock` | `QuorumClock` on the bundle's or the default time sources (08). Built; tested with stand-in sources, and against the public operators only as far as one network allowed (08). |
| `createStores` | `memory`, `file` (no network); `dynamodb` on `platform.dial` | `dynamodb`: same code, TLS mandatory. Other networked backends: not built (N-doc §9). |
| `assertExposureAllowed` | Loopback or `--dangerously-insecure` | TLS and tokens mandatory |

Everything above the seams (CLI, config, API, `Signer`) is the code that will run inside the TEE.

## Not built

| Item | Effect today |
| --- | --- |
| Leak-detector test | Nothing proves that no code opens a socket outside `TeePlatform`. Known direct users in the signer: none besides `platform/none.ts`. The forwarder uses `net` by design. |
| `--tee nitro` end to end | Forwarder, platform and entry point are built and tested over vsock loopback. A Nitro signer still cannot start: no `aws-kms-nitro` release to open a bundle (TODO 17). The clock (08) and a networked store (`dynamodb`, 03) are wired. Never run in an enclave: the probe image (05a "Hardware probe") is the first thing to run there. |
| Enclave and parent images | `Dockerfile` targets `enclave`, `enclave-probe`, `parent` build on linux/arm64; the parent files and addon run on Amazon Linux 2023 in Docker. No EIF has been built from them (`nitro-cli` needs a Nitro host). Not reproducible (TODO 9). |
| EIP-3076 import / export | A bundle with `interchange` refuses to start. Only fresh keys are safe. |
| Networked stores in the application: `postgres`, `s3` | Refuse to start. `dynamodb` is built (03): several signers can share one store of two tables. Tested against DynamoDB Local only. |
| KMS key release, `s3://` / `awssm://`, `bundle tls`, `history export` | Not available |
| `signer_history_buffer_entries` | Not emitted: the buffer is private to `Signer` |
| Bearer token support in lodestar's validator client | A lodestar validator client needs a signer without `api.auth` (06) |

## Verified

- Unit and integration tests in `packages/remote-signer/test`: bundle round trip and tampering, payload validation, every Web3Signer message type lodestar sends, roles, TLS, slashing refusals over HTTP, restart on the file store, CLI flags.
- The built executable in plaintext mode on Hoodi's config: keys listed, health, metrics, clean exit on `SIGTERM`.

- A kurtosis devnet (2026-11-21): two signers, 256 keys, lodestar v1.51.0 beacon nodes and validator clients. Every duty signed through the signers, finality reached, and the adversarial and failure-injection runs in `docs/pages/remote-signer/testing.md`.
- `--tee mock` end to end (`test/e2e-mainnet/mockPlatform.test.ts`): the test executable (`test/utils/mock/cli.ts`) as forwarder with the signer as its child; TLS ends in the signer; restart keeps slashing protection; a killed forwarder or signer ends the other.
- Forwarder and forwarded platform over real `AF_VSOCK` (loopback, Linux 6.10 in Docker): launch config, inbound, outbound proxy, 8 MiB through one stream.
- Hardening end-to-end tests: hostile clients, damaged store, crashes under load, one signer per directory.
- `dynamodb` store (2026-11-24), `test/e2e-mainnet/dynamodbStore.test.ts` against DynamoDB Local 3.3.2 behind a TLS server that verifies request signatures: restart keeps protection; double vote, surround vote and double block refused; two signers on one store sign at most one of 20 conflicting attestations and blocks; records and history each in their own table and none in the other; a signer on a platform with `hostTrusted` false boots and signs with every store connection dialled by the platform; boot refusals (no table, no history table, one table for both, wrong key schema, no `meta`, table names swapped, other network, refused key, key without a write, history or delete permission, unknown certificate); boot checks change neither table; `--tee mock` through the forwarder. Unit tests: same server on an in-memory DynamoDB; a hostile `AWS_*` environment and hostile AWS configuration files have no effect and the files are not opened.
- Load: 8,000 keys in one process (`specs/performance-optimization.md`).
- `NtsTimeSource` (08 "NTS adapter"): unit tests against an in-process NTS server; authenticated exchanges with one public operator. Not wired into the application.

Audit findings and their status: [10-audit.md](./10-audit.md).

Not verified: a public network; any validator client other than lodestar; TLS and tokens on a devnet; a wrong host clock; more than about half an hour of continuous running; the `dynamodb` store against the DynamoDB service, its IAM policy, and its latency through a forwarder.
