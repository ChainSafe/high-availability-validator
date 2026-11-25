# Remote Signer Spec

Status: **draft 1** — for review. Nothing here is final.

Highly available Web3Signer-compatible remote signer. Signing optionally runs in a TEE.

## Security Assumptions

Guarantees: validator keys cannot be extracted; no slashable message is ever signed.

They hold if all of these hold:

| # | Assumption | If it fails |
| --- | --- | --- |
| A1 | The TEE hardware and its attestation are sound | Key extraction |
| A2 | The signer image is correct, and its published measurement is the one in the KMS key policy | Key extraction, slashable signature |
| A3 | KMS releases the bundle key only under that policy; no other principal can decrypt | Key extraction |
| A4 | Bundles are created on a trusted machine; plaintext keys do not persist outside them | Key extraction |
| A5 | The slashing store gives linearizable per-key compare-and-swap, is never rolled back, and its administrator is honest | Slashable signature |
| A6 | The slashing store's server time is correct | Far-future signature (key lockout, latent surround vote) |
| A7 | No copy of a key signs outside this store | Slashable signature |

Not assumed (may be malicious): the operator at runtime, the machine outside the TEE, the Nitro forwarder, the network, the load balancer, launch flags, API clients.

`--tee none`: A1–A3 are replaced by "the machine and its operator are trusted".

Detail: [01-architecture.md](./01-architecture.md) (trust boundary, threat model).

## Topology

```mermaid
graph LR
  VC["Validator clients"] -->|"TLS"| LB["Load balancer (TCP passthrough)"]
  subgraph T1["TEE\n(TLS termination)"]
    S1["Signer 1"]
  end
  subgraph T2["TEE\n(TLS termination)"]
    S2["Signer N"]
  end
  LB -->|"TLS"| S1
  LB -->|"TLS"| S2
  S1 -->|"TLS"| DB["Slashing store"]
  S2 -->|"TLS"| DB
  S1 -.->|"boot"| KMS["KMS"]
  S1 -.->|"boot"| SRC["Secret source"]
  S2 -.->|"boot"| KMS
  S2 -.->|"boot"| SRC
```

- One process per signer: API server + signing, all inside the TEE (D19). All TLS ends there (D6).
- N identical stateless signers, one shared slashing store (D5). The store is the sole arbiter (D3).
- Boot: fetch encrypted bundle → attest → KMS releases the bundle key → load keys → verify store → open API.
- Nitro only: an untrusted byte forwarder on the parent instance carries traffic in and out of the enclave (05).
- `--tee none`: same process, no TEE.

## Documents

| Doc | Content |
| --- | --- |
| [00-desgin-assumptions.md](./00-desgin-assumptions.md) | Approximately 10,000-validator design target, duty load, proposed latency budgets, durability and availability assumptions |
| [01-architecture.md](./01-architecture.md) | Components, trust boundary, threat model, HA, flows |
| [02-signer.md](./02-signer.md) | `Signer` library: interface, construction, key management, sign pipeline |
| [03-slashing-store.md](./03-slashing-store.md) | Slashing rules, `ISlashingStore` backend interface, backends |
| [03b-slashing-store-research.md](./03b-slashing-store-research.md) | Survey of other clients, options, decision record |
| [03c-signing-history.md](./03c-signing-history.md) | Append-only EIP-3076 history log, expiry, export |
| [03d-storage-considerations.md](./03d-storage-considerations.md) | Storage threat model, HA guarantees, backend options, rollback protection |
| [04-secrets.md](./04-secrets.md) | Secret bundle, sources, key release |
| [05-tee.md](./05-tee.md) | `TeePlatform` interface, `none`, `nitro`, Nitro forwarder |
| [05a-tee-aws.md](./05a-tee-aws.md) | AWS Nitro in detail: enclave model, image, boot, attestation, KMS key release, parent setup |
| [aws-implementation.md](./aws-implementation.md) | Ohio On-Demand instance comparison, colocated PostgreSQL, EBS versus local NVMe, and the hardware benchmark plan |
| [05b-tee-gcp.md](./05b-tee-gcp.md) | GCP Confidential Space: launcher, attestation token, workload identity federation, Cloud KMS; the mutable release rule |
| [05c-tee-azure.md](./05c-tee-azure.md) | Azure confidential containers: CCE policy, SNP report, Azure Attestation, Key Vault secure key release |
| [05d-nitro-kernel.md](./05d-nitro-kernel.md) | Nitro enclave kernel: AWS's design as the baseline, invariants, every deviation with its risk, tests, decisions |
| [06-cli-api.md](./06-cli-api.md) | CLI, Web3Signer API, TLS, metrics |
| [07-load-balancing.md](./07-load-balancing.md) | Load balancer requirements, settings, failover behaviour |
| [08-clock.md](./08-clock.md) | Time sources and their trust per platform, proposed clock design, open items |
| [09-implementation.md](./09-implementation.md) | What is built today (no TEE): modules, boot, sign path, where the TEE attaches |
| [10-audit.md](./10-audit.md) | Audit findings and their status |
| [11-secrity-procedures.md](./11-secrity-procedures.md) | Operational roles, code approval, first-deployment credential boundaries, and deferred recovery procedures |
| [firewall-settings.md](./firewall-settings.md) | Ports to open, inbound and outbound, for operators |
| [../performance-optimization.md](../performance-optimization.md) | Measurements at 8,000 keys and ranked optimizations (not applied) |

## Exclusions

Out of scope. Not planned.

- Threshold / distributed signing.
- `/reload`.
- Execution-layer (eth1) signing.

## Todos

Not in this draft. Planned or possible later.

- Lodestar validator client flag to send the bearer token (06 Authentication).
- Keymanager API on the remote signer. `Signer` has the methods; they are not wired to the API because a change cannot reach all N signers. When added: same bearer-token authentication as Lodestar's keymanager API; persistence in the application.
- Post-quantum keys. The interface must allow them; not implemented.
- Content policy for validator registrations (fee recipient allowlist, gas limit bounds, timestamp bound). Today registrations are signed for any `signing` client.
- Stateless validity checks on attestation data that Lodestar's validator makes (`target.epoch` equals the epoch of `slot`; `index` is 0 after Electra). For team discussion.

## Decisions

| # | Decision |
| --- | --- |
| D1 | Trusted: the measured signer image. Untrusted: operator, machine outside the TEE, launch flags. |
| D2 | Protect against: key extraction, slashable signatures. |
| D3 | Slashing store is the sole arbiter of what is safe to sign. |
| D4 | Store credentials have the same protection as validator keys. |
| D5 | HA = N identical stateless signers + one shared store. No threshold signing. |
| D6 | All TLS terminates in the signer: client API, KMS, store, secret source. API certificate + key live in the bundle. |
| D7 | Signer is TypeScript on Node. |
| D8 | Remote signer loads all bundle secrets at boot, held in memory, and exposes no runtime key management. `Signer` supports adding and removing keys at runtime for other applications. |
| D9 | Design target: about 10,000 active validator keys per deployment, not a hard maximum. Per-host and failover capacity require measurement; see [00-desgin-assumptions.md](./00-desgin-assumptions.md). |
| D10 | Pluggable: TEE backend, slashing store backend, secret source, key release. |
| D11 | Same signer runs with or without TEE. Non-TEE is first class (dev, test). |
| D12 | Signature scheme is not hard-coded to BLS (post-quantum later). |
| D13 | Forks supported: from the previous fork onward (previous, current, and later forks Lodestar implements). Fork and domain selection come from lodestar `BeaconConfig`, never from the request. |
| D14 | Withdrawn (was: SSZ host↔core RPC). Superseded by D19. |
| D15 | Slashing model: windowed history, one record per key per duty, one compare-and-swap per signature. |
| D16 | Signer refuses future-dated blocks and attestations. Time comes from the slashing store, not the operator. |
| D17 | Every slashable signature is also logged to an append-only EIP-3076 history. Asynchronous, non-authoritative, optional expiry. |
| D18 | Non-standard `attested` query endpoint for HA validator cluster members. Read-only. |
| D19 | One topology: the whole signer (API + signing) runs inside the trust boundary on every platform. Nitro only: an untrusted byte forwarder outside the enclave. No host/core split, no RPC. |
| D20 | `Signer` is an architecture-agnostic library: it receives decrypted keys, config and connected stores, and exposes one strongly typed sign method per message type. Obtaining secrets, connecting stores, TEEs and high availability are application concerns. |
| D21 | Voluntary exits require a separate `admin` role; the everyday `signing` role cannot request one. Validator registrations are ordinary signing. No content policy in `Signer`. |

## Open questions

Recommendation in **bold**.

| # | Question |
| --- | --- |
| Q3 | Who initializes the store and imports EIP-3076 history, given store credentials are signer-only? **Remote signer does it at boot: `SlashingInterchange.import` with an optional interchange item from the bundle.** |
| Q4 | Where does security-critical config live (store endpoint, network)? Launch flags are untrusted. **In the encrypted bundle.** See 04. |
| Q6 | Keys in bundle as EIP-2335 keystore + password (scrypt ≈ 1 s/key → ~15 min boot for 1000 keys) or raw secret key? **Support both; recommend raw, bundle encryption already protects it.** |
| Q7 | Nitro: Node has no built-in vsock (listen + connect) or NSM access. **Small N-API addon** vs `socat` shim. See 05. |
| Q8 | Answered 2026-11-22: accepted for now. AWS credentials for the S3/DynamoDB store are static IAM keys in the bundle, tied to a store-only service role. Rotation = new bundle + restart. To refine later. |
| Q11 | Answered: bearer token, hashes in the bundle (06 Authentication). Lodestar's external signer client sends no credentials today, so authentication is optional outside a TEE. |

## Language: TypeScript vs Zig

Analysis of moving the project to Zig. Checked on 2026-11-11 against ChainSafe/lodestar `unstable` @ `d2440f7e84` and the Zig 0.16.0 standard library.

What exists in Zig today (lodestar `src/`, ~440 files, consolidated into the monorepo 2026-10-29, pinned to Zig 0.16.0):

| Signer needs | Lodestar Zig | Status |
| --- | --- | --- |
| SSZ types, all forks through heze | `src/ssz`, `src/consensus_types`, `src/fork_types` | Exists |
| Network config, fork schedule, domains | `src/config` (`BeaconConfig.getDomain`, networks) | Exists |
| Signing root | `src/state_transition/utils/signing_root.zig` | Exists |
| BLS secret key, sign | `src/bls` (blst.zig) | Exists |
| Node binding for TypeScript callers | `bindings/` (`@lodestar/native`, zapi) | Exists |
| Fuzzing harness | `test/fuzz`, `pkg/afl++` | Exists |
| Keystore decryption (EIP-2335) | — | Missing; primitives (scrypt, PBKDF2, AES) are in the standard library |
| Slashing protection, Web3Signer API, validator client | — | Missing |

What the Zig 0.16.0 standard library provides:

| Signer needs | Standard library | Status |
| --- | --- | --- |
| HTTP server, JSON | `std.http.Server`, `std.json` | Exists |
| TLS client (KMS, store, secret source) | `std.crypto.tls.Client` | Exists |
| TLS server (D6) | — | Missing; needs a C library |
| vsock | `AF.VSOCK` in `std.os.linux` | Exists |
| RSA decryption (Nitro KMS recipient unwrap) | Signature verification only | Missing |
| Cloud SDKs (KMS, S3, DynamoDB, Secrets Manager, GCP, Azure), Postgres | — | Missing; hand-written clients and request signing |

Benefits:

| Benefit | Why it matters here |
| --- | --- |
| Smaller trusted code | A static binary replaces Node, V8 and the npm dependency tree inside the TEE; easier to audit and to build reproducibly |
| Control of secret memory | Keys can be zeroed and never copied; under a garbage collector that is best effort only |
| Native Nitro access | vsock and the attestation device are plain syscalls; no native addon (Q7) |
| Smaller, faster-booting enclave image | Less memory reserved per signer |
| Fits the Lodestar direction | Consensus code is reused in Zig as it is today in TypeScript; a Zig signer ports into lodestar `src/` |

Performance is not a benefit: ~31 signatures per slot per 1000 keys, and BLS is already native.

Tradeoffs:

| Cost | Detail |
| --- | --- |
| No memory safety | The signer parses HTTP, TLS and JSON from untrusted clients inside the TEE (D19). A memory bug there is a key-extraction bug; JavaScript rules that class out. Mitigation: the fuzzing harness and the Zig rules in lodestar `AGENTS.md`. |
| Infrastructure to build | TLS server via a C library; KMS, store and secret-source clients; RSA unwrap; keystore decryption |
| Pre-1.0 language | Breaking changes each release. Cost already carried by the Lodestar team. |
| Repo layout | TypeScript packages live in `packages/`; Zig modules live in `packages-zig/` and use the root `build.zig` + `build.zig.zon` |
| HA validator | No validator client exists in Zig. It stays TypeScript, or is a full rewrite. |
| Shared signer core | Embedded use in a TypeScript validator goes through the existing binding pattern (`bindings/`) |

Decision: TypeScript only (D7). Zig is not used in this project. This section is kept as the record of the discussion.
