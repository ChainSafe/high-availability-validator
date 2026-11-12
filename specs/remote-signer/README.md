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
| [01-architecture.md](./01-architecture.md) | Components, trust boundary, threat model, HA, flows |
| [02-signer.md](./02-signer.md) | `Signer` interface, sign pipeline |
| [03-slashing-store.md](./03-slashing-store.md) | Slashing rules, `SlashingStore` backend interface, backends |
| [03b-slashing-store-research.md](./03b-slashing-store-research.md) | Survey of other clients, options, decision record |
| [03c-signing-history.md](./03c-signing-history.md) | Append-only EIP-3076 history log, expiry, export |
| [03d-storage-considerations.md](./03d-storage-considerations.md) | Storage threat model, HA guarantees, backend options, rollback protection |
| [04-secrets.md](./04-secrets.md) | Secret bundle, sources, key release |
| [05-tee.md](./05-tee.md) | `TeePlatform` interface, `none`, `nitro`, Nitro forwarder |
| [06-cli-api.md](./06-cli-api.md) | CLI, Web3Signer API, TLS, metrics |
| [07-load-balancing.md](./07-load-balancing.md) | Load balancer requirements, settings, failover behaviour |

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
| D8 | All secrets loaded at boot, held in memory. No runtime key management. |
| D9 | Scale target: 100 keys typical, 1000 max per signer. |
| D10 | Pluggable: TEE backend, slashing store backend, secret source, key release. |
| D11 | Same signer runs with or without TEE. Non-TEE is first class (dev, test, embedded in validator). |
| D12 | Signature scheme is not hard-coded to BLS (post-quantum later). |
| D13 | Forks supported: current and previous only. |
| D14 | Withdrawn (was: SSZ host↔core RPC). Superseded by D19. |
| D15 | Slashing model: windowed history, one record per key per duty, one compare-and-swap per signature. |
| D16 | Signer refuses future-dated blocks and attestations. Time comes from the slashing store, not the operator. |
| D17 | Every slashable signature is also logged to an append-only EIP-3076 history. Asynchronous, non-authoritative, optional expiry. |
| D18 | Non-standard `attested` query endpoint for HA validator cluster members. Read-only. |
| D19 | One topology: the whole signer (API + signing) runs inside the trust boundary on every platform. Nitro only: an untrusted byte forwarder outside the enclave. No host/core split, no RPC. |

## Non-goals (v1)

- Threshold / distributed signing.
- Keymanager API, runtime key import/delete, `/reload`.
- Execution-layer (eth1) signing.
- Post-quantum keys (interface must allow, not implemented).
- Client authentication. Possible later add-on: mTLS with a client CA in the bundle, verified in the signer.

## Open questions

Recommendation in **bold**.

| # | Question |
| --- | --- |
| Q1 | Anyone reaching the API port can forge non-slashable requests: `VALIDATOR_REGISTRATION` (redirect fee recipient), `VOLUNTARY_EXIT`. In scope? **Yes: policy from the bundle — fee-recipient allowlist, exits disabled by default.** |
| Q2 | Closed → D15. See 03b. |
| Q3 | Who initializes the store and imports EIP-3076 history, given store credentials are signer-only? **Signer does it at boot from an optional interchange item in the bundle.** |
| Q4 | Where does security-critical config live (store endpoint, network)? Launch flags are untrusted. **In the encrypted bundle.** See 04. |
| Q5 | Closed → signer fetches bundles (D19). Nitro `file://`: forwarder supplies the bytes (05). |
| Q6 | Keys in bundle as EIP-2335 keystore + password (scrypt ≈ 1 s/key → ~15 min boot for 1000 keys) or raw secret key? **Support both; recommend raw, bundle encryption already protects it.** |
| Q7 | Nitro: Node has no built-in vsock (listen + connect) or NSM access. **Small N-API addon** vs `socat` shim. See 05. |
| Q8 | AWS credentials for S3/DynamoDB store must be signer-only → static IAM user keys in bundle. Rotation = new bundle + restart. Acceptable? |
| Q9 | Package split. **`@lodestar/signer` (`SignerCore`, store, secrets; reused by ha-validator) + `@chainsafe/remote-signer` (CLI, API server, TEE platforms, forwarder).** |

## Language: TypeScript vs Zig

Analysis of moving the project to Zig (D7). From memory; Zig's current state not re-checked.

Benefits:

| Benefit | Why it matters here |
| --- | --- |
| Smaller trusted code | A static binary replaces Node, V8 and the npm dependency tree inside the TEE; easier to audit and to build reproducibly |
| Control of secret memory | Keys can be zeroed and never copied; under a garbage collector that is best effort only |
| Native Nitro access | vsock and the attestation device are plain syscalls; no native addon (Q7) |
| Smaller, faster-booting enclave image | Less memory reserved per signer |

Performance is not a benefit: ~31 signatures per slot per 1000 keys, and BLS is already native.

Tradeoffs:

| Cost | Detail |
| --- | --- |
| No memory safety | The signer parses HTTP, TLS and JSON from untrusted clients inside the TEE (D19). A memory bug there is a key-extraction bug; JavaScript rules that class out. |
| Thin ecosystem | No official cloud SDKs: KMS, S3, DynamoDB, Secrets Manager, GCP and Azure calls hand-written, including request signing. Postgres, CBOR / COSE and RSA unwrap need C libraries or new code. |
| TLS server | Standard library has a TLS client but no server (unverified); terminating TLS in the signer (D6) means linking a C TLS library |
| Pre-1.0 language | Breaking changes each release; I/O and async in flux |
| Lodestar reuse lost | Types, fork config, signing roots, logger, CLI conventions. ChainSafe's Zig consensus libraries may cover part (maturity unverified). |
| Repo goal broken | Packages are meant to be copied into the Lodestar monorepo unchanged |
| HA validator rewrite | It builds on Lodestar's validator client; in Zig it starts from zero |
| Shared signer core | Embedding the signer in a TypeScript validator would need a native binding |
| Slower to build and review | Fewer reviewers; weaker tooling |

Recommendation:

- Do not move the whole project. The case for Zig exists only for the signer inside the TEE, and there the memory-safety cost offsets the smaller footprint.
- v1: TypeScript. Write the Nitro native addon (vsock + attestation device, Q7) in Zig.
- Later, if a minimal enclave binary becomes a priority: port the signer alone. Interfaces, record formats and rules in these specs are language-neutral; only D7 and the Lodestar-reuse notes change.
- HA validator stays TypeScript either way.
