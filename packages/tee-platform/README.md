# @lodestar/tee-platform

Provider-agnostic interface between an application running in a TEE and the outside world. Intended for both `@chainsafe/remote-signer` and `@chainsafe/ha-validator`.

**Status: interfaces and stubs only.** Every factory and stub throws `NotImplementedError`. Nothing consumes this package yet; the working Nitro code is still in `packages/remote-signer`. Tracking: root `TODO.md`, "TEE platform expansion". Reasoning and sources: [platform boundary research](../../specs/research/tee-platform-boundary.md), [platform survey](../../specs/research/tee-platform-survey.md).

## Two sides

| Side    | Type           | Where                                               | Trusted        |
| ------- | -------------- | --------------------------------------------------- | -------------- |
| Inside  | `Platform`     | In the TEE, used by the application                 | Yes (attested) |
| Outside | `PlatformHost` | On the host, only where we launch the TEE ourselves | No             |

Each `Platform` capability is **native** (direct OS call) or **bridged** (client of a `HostService` over a `Channel`). The application cannot tell which.

| Capability  | Member            | Notes                                                                           |
| ----------- | ----------------- | ------------------------------------------------------------------------------- |
| Network     | `network`         | Untrusted byte transport; callers layer TLS                                     |
| Attestation | `attestation`     | Platform owns how key and nonce are bound into evidence                         |
| Clock       | `clock`           | Elapsed counter only, with stated trust; wall time comes from `@lodestar/clock` |
| Entropy     | `entropy`         | Seed material, with stated trust                                                |
| Launch      | `launch`          | Unmeasured config (opaque bytes) and measured values                            |
| Lifecycle   | `lifecycle`       | Logs, ready, stop                                                               |
| Keys        | `keys`            | `PlatformKeyService`: one implementation per release service, not per platform  |
| Secrets     | `secret<T>(spec)` | `PlatformSecret<T>`: source + key named by the envelope + `decode`              |

## Platforms

| Name                     | `network` | `launch` / `lifecycle` | Host services                                        | Default keys |
| ------------------------ | --------- | ---------------------- | ---------------------------------------------------- | ------------ |
| `none`                   | Native    | Native                 | No host                                              | `passphrase` |
| `nitro-enclave`          | Bridged   | Bridged                | launch-config, lifecycle, network                    | `aws-kms`    |
| `nitro-sandbox`          | Native    | Bridged                | launch-config, lifecycle                             | `aws-kms`    |
| `azure-aci`              | Native    | Native                 | No host                                              | `azure-skr`  |
| `gcp-confidential-space` | Native    | Native                 | No host                                              | `gcp-kms`    |
| `sev-snp`                | Native    | Bridged                | launch-config, lifecycle, evidence-helper (optional) | `broker`     |
| `tdx`                    | Native    | Bridged                | launch-config, lifecycle, evidence-helper            | `broker`     |

## Layout

| Path                    | Contents                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `src/platform.ts`       | `Platform`, `PlatformName`, `createPlatform`                                               |
| `src/host.ts`           | `PlatformHost`, `Launcher`, `LaunchSpec`, `createPlatformHost`                             |
| `src/capabilities/`     | One interface per capability, plus `Trust`                                                 |
| `src/secrets/`          | `PlatformKey`, `PlatformKeyService`, `SecretEnvelope`, `SecretSource`, `PlatformSecret<T>` |
| `src/secrets/keys/`     | Release services: `awsKms`, `azureSkr`, `gcpKms`, `broker`, `passphrase`                   |
| `src/secrets/sources/`  | Envelope locations: `launchConfig`, `file`, `url`                                          |
| `src/native/`           | Shared native capability implementations                                                   |
| `src/bridge/`           | `Channel`, protocol, bridged capability clients (inside), host services (outside)          |
| `src/platforms/<name>/` | `platform.ts` (inside) and, where one exists, `host.ts` (outside)                          |
