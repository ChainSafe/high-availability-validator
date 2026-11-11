# 01 — Architecture

## Components

| Component | Runs | Trusted | Responsibility |
| --- | --- | --- | --- |
| Host | VM / bare metal ("EC2") | No | CLI, Web3Signer HTTPS API, TEE lifecycle, RPC client, outbound TCP proxy, metrics |
| Core | TEE, or in host process when `--tee none` | Yes | Load secrets, slashing check, sign |
| TEE backend | Both sides | Split | Launch core, host↔core channel, attestation |
| Slashing store | External | Yes (integrity) | Per-key signing records, atomic compare-and-swap, time |
| Secret source | External | No (ciphertext only) | Holds encrypted bundle |
| KMS | External | Yes | Releases bundle key only to attested core |

```mermaid
graph LR
  VC["Validator client"] -->|"HTTPS Web3Signer API"| API
  subgraph HOST["Host (untrusted)"]
    API["API server"] --> RS["Signer client"]
    PX["TCP proxy"]
  end
  subgraph TEE["TEE (trusted)"]
    CORE["Core"]
  end
  RS -->|"RPC over channel"| CORE
  CORE -->|"TLS tunnelled"| PX
  PX --> KMS["KMS"]
  PX --> SRC["Secret source"]
  PX --> DB["Slashing store"]
```

With `--tee none` the TEE box collapses into the host process: no channel, no proxy.

## Trust boundary

- Core trusts only: its own measured image, the decrypted bundle, KMS, the slashing store.
- Core does **not** trust: host, RPC input, host-supplied config, network path.
- Every byte leaving the core to an external service is inside TLS terminated in the core. Host proxy sees ciphertext only.
- Plaintext secrets never leave the core. RPC responses carry only public keys, signatures, errors.

## Threat model

| Threat | Mitigation |
| --- | --- |
| Key extraction from host / disk / secret source | Keys exist in plaintext only in core memory. Bundle key released by KMS only to matching attestation. |
| Host requests slashable signature | Core checks the request against the key's store record and writes the new entry before every slashable signature. |
| Host forges or replays requests | Allowed. Store decides. Non-slashable forgeries: Q1. |
| Host points core at an empty / fake store | Store endpoint + credentials come from the bundle, not the host. Store `meta` record must match bundle network. |
| Host tampers with store traffic | TLS from core; CA roots baked in image. |
| Host writes store directly | Host has no store credentials (D4). |
| Host requests a far-future signature (key lockout, latent surround vote) | Core refuses slots / targets ahead of store time (03). |
| Store rollback while core is up | Core keeps an in-memory floor per key; never accepts an older record. |
| Two signers race on one duty | Store CAS: one wins; loser refuses unless identical signing root. |

Out of scope: an attacker who already holds raw keys; a malicious store administrator; TEE hardware breaks; denial of service by the host.

## High availability

- N signers, each: one host + one core. Stateless. All identical bundle, all one store.
- Front: load balancer or client-side failover. Health check: `GET /upcheck`.
- Safety does not depend on how many signers are active or on routing. Only on store CAS.
- Store must give linearizable per-key CAS. Multi-region is allowed only if that still holds.

```mermaid
graph LR
  VC1["VC"] --> LB["Load balancer"]
  VC2["VC"] --> LB
  LB --> S1["Signer 1"]
  LB --> S2["Signer 2"]
  LB --> S3["Signer N"]
  S1 --> DB["Slashing store"]
  S2 --> DB
  S3 --> DB
```

## Boot flow (Nitro)

```mermaid
sequenceDiagram
  participant H as Host
  participant C as Core (enclave)
  participant K as KMS
  participant S as Secret source
  participant D as Slashing store
  H->>C: launch enclave (EIF)
  H->>C: RPC init(hostConfig)
  C->>S: fetch bundle (TLS via proxy)
  C->>C: attest(ephemeral RSA pubkey)
  C->>K: Decrypt(encryptedDataKey, attestation) (TLS via proxy)
  K-->>C: data key, encrypted to ephemeral pubkey
  C->>C: decrypt bundle, load keys
  C->>D: connect with bundle credentials, verify meta
  C-->>H: ready(publicKeys)
  H->>H: open API port
```

Any failure: core exits, host exits non-zero. API port never opens before `ready`.

## Sign flow

```mermaid
sequenceDiagram
  participant V as VC
  participant H as Host
  participant C as Core
  participant D as Slashing store
  V->>H: POST /api/v1/eth2/sign/{pubkey}
  H->>C: RPC sign(pubkey, request)
  C->>C: validate, compute signing root
  alt slashable (BLOCK_V2, ATTESTATION)
    C->>D: get record
    D-->>C: record, server time
    C->>C: time bound, apply rules
    C->>D: conditional put
    D-->>C: ok / conflict (retry)
  end
  C->>C: sign
  C-->>H: signature | error
  H-->>V: 200 | 400 | 404 | 412 | 500
```

Order is fixed: store write succeeds **before** signing. Sign failure after write is safe (missed duty, no slashing).
