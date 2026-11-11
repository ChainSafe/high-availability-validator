# Remote Signer Spec

Status: **draft 1** — for review. Nothing here is final.

Highly available Web3Signer-compatible remote signer. Signing optionally runs in a TEE. First TEE: AWS Nitro Enclaves.

## Documents

| Doc | Content |
| --- | --- |
| [01-architecture.md](./01-architecture.md) | Components, trust boundary, threat model, HA, flows |
| [02-signer.md](./02-signer.md) | `Signer` interface, sign pipeline |
| [03-slashing-store.md](./03-slashing-store.md) | Slashing rules, `SlashingStore` backend interface, backends |
| [03b-slashing-store-research.md](./03b-slashing-store-research.md) | Survey of other clients, options, decision record |
| [03c-signing-history.md](./03c-signing-history.md) | Append-only EIP-3076 history log, expiry, export |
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
| D6 | All TLS terminates in the signer: client API, KMS, store, secret source. API certificate + key and optional client CA (mTLS) live in the bundle. |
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

## Open questions

Recommendation in **bold**.

| # | Question |
| --- | --- |
| Q1 | Without mTLS, anyone reaching the API port can forge non-slashable requests: `VALIDATOR_REGISTRATION` (redirect fee recipient), `VOLUNTARY_EXIT`. In scope? **Yes: policy from the bundle — fee-recipient allowlist, exits disabled by default.** |
| Q2 | Closed → D15. See 03b. |
| Q3 | Who initializes the store and imports EIP-3076 history, given store credentials are signer-only? **Signer does it at boot from an optional interchange item in the bundle.** |
| Q4 | Where does security-critical config live (store endpoint, network)? Launch flags are untrusted. **In the encrypted bundle.** See 04. |
| Q5 | Closed → signer fetches bundles (D19). Nitro `file://`: forwarder supplies the bytes (05). |
| Q6 | Keys in bundle as EIP-2335 keystore + password (scrypt ≈ 1 s/key → ~15 min boot for 1000 keys) or raw secret key? **Support both; recommend raw, bundle encryption already protects it.** |
| Q7 | Nitro: Node has no built-in vsock (listen + connect) or NSM access. **Small N-API addon** vs `socat` shim. See 05. |
| Q8 | AWS credentials for S3/DynamoDB store must be signer-only → static IAM user keys in bundle. Rotation = new bundle + restart. Acceptable? |
| Q9 | Package split. **`@lodestar/signer` (`SignerCore`, store, secrets; reused by ha-validator) + `@chainsafe/remote-signer` (CLI, API server, TEE platforms, forwarder).** |
| Q10 | mTLS (`api.clientCa`): optional or required in a TEE? **Optional, recommended.** |
