# 01 — Architecture

One topology (D19): the whole signer — CLI, API server, secrets, slashing check, signing — is one process inside the trust boundary. Platforms differ only in how bytes get in and out and how the process proves what it is.

## Components

| Component | Runs | Trusted | Responsibility |
| --- | --- | --- | --- |
| Signer | TEE, or a plain process when `--tee none` | Yes | Web3Signer HTTPS API, load secrets, slashing check, sign, metrics |
| TEE platform | Inside the signer | Yes | `listen`, `dial`, `attest` (05) |
| Forwarder | Nitro parent instance only | No | Launch enclave, forward bytes in and out. Sees ciphertext only. |
| Slashing store | External | Yes (integrity) | Per-key signing records, atomic compare-and-swap, time |
| Secret source | External | No (ciphertext only) | Holds encrypted bundle |
| KMS | External | Yes | Releases bundle key only to an attested signer |

```mermaid
graph LR
  VC["Validator client"] -->|"HTTPS Web3Signer API"| API
  subgraph TEE["Signer (trusted, measured)"]
    API["API server"] --> CORE["Signer core"]
  end
  CORE -->|"TLS"| KMS["KMS"]
  CORE -->|"TLS"| SRC["Secret source"]
  CORE -->|"TLS"| DB["Slashing store"]
```

Nitro only: the enclave has no network. A forwarder on the parent instance moves bytes; both TLS sessions still end inside the enclave.

```mermaid
graph LR
  VC["Validator client"] -->|"TCP"| FWD
  subgraph PARENT["Parent instance (untrusted)"]
    FWD["Forwarder"]
  end
  subgraph ENC["Enclave (trusted)"]
    SIG["Signer"]
  end
  FWD <-->|"vsock"| SIG
  FWD -->|"TCP"| EXT["KMS / secret source / store"]
```

## Trust boundary

- Trusted: the measured signer image, the decrypted bundle, KMS, the slashing store.
- Untrusted: the operator, the machine outside the TEE, the forwarder, launch flags, the network path.
- Every byte entering or leaving the signer is inside TLS terminated in the signer (D6). Exceptions carry no secrets: metrics, logs, launch config, cloud metadata requests.
- Plaintext secrets never leave the signer.
- Cost accepted with D19: HTTP, TLS and JSON parsing are inside the trusted code.

## Threat model

| Threat | Mitigation |
| --- | --- |
| Key extraction from machine / disk / secret source | Keys exist in plaintext only in signer memory. Bundle key released by KMS only to matching attestation. |
| Request for a slashable signature | Signer checks the request against the key's store record and writes the new entry before every slashable signature. |
| Forged or replayed requests from anyone who can reach the API port | Slashable: store decides. Voluntary exit: `admin` role only (06). Other non-slashable types: bearer token (06); allowed without one only when the bundle sets no `api.auth`, which a TEE refuses. |
| Forged responses to the validator client | TLS server key exists only in the bundle. |
| Operator points signer at an empty / fake store | Store endpoint + credentials come from the bundle, not from flags. Store `meta` record must match bundle network. |
| Tampering with store / KMS traffic | TLS from the signer; CA roots baked in the image. |
| Operator writes store directly | Operator has no store credentials (D4). |
| Malicious launch flags | Flags carry only locations and non-safety options (06 `LaunchConfig`). |
| Far-future signature request (key lockout, latent surround vote) | Signer refuses slots / targets ahead of store time (03). |
| Store rollback while signer is up | In-memory floor per key; never accepts an older record. |
| Two signers race on one duty | Store CAS: one wins; loser refuses unless identical signing root. |

Out of scope: an attacker who already holds raw keys; a malicious store administrator; TEE hardware breaks; denial of service by the operator or forwarder.

## High availability

- N signers. Stateless. All identical bundle, all one store.
- Front: TCP passthrough load balancer (TLS ends in the signer) or client-side failover. Details: [07](./07-load-balancing.md).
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

For AWS PostgreSQL placement, explicit administrator trust and the required failure behavior, see
[11 — AWS deployment](./11-aws-deployment.md). Separate hosts establish a security boundary only when
administrative access is also separated; shared parents are trusted for database integrity.

## Boot flow

Steps marked _Nitro_ exist only there; elsewhere the signer process is started directly and connects directly.

```mermaid
sequenceDiagram
  participant F as Forwarder (Nitro)
  participant C as Signer
  participant K as KMS
  participant S as Secret source
  participant D as Slashing store
  F->>C: launch enclave (EIF)
  C->>F: read launch config
  C->>S: fetch bundle (TLS)
  C->>C: attest(ephemeral pubkey)
  C->>K: unwrap data key with attestation (TLS)
  K-->>C: data key
  C->>C: decrypt bundle, load keys
  C->>D: connect with bundle credentials, verify meta
  C->>C: listen on API port
  F->>F: open TCP port, forward to enclave
```

Any failure: signer exits non-zero. API port never opens before keys and store are ready.

## Sign flow

```mermaid
sequenceDiagram
  participant V as VC
  participant C as Signer
  participant D as Slashing store
  V->>C: POST /api/v1/eth2/sign/{pubkey} (TLS ends in signer)
  C->>C: parse, validate, compute signing root
  alt slashable (BLOCK_V2, ATTESTATION)
    C->>D: get record
    D-->>C: record, server time
    C->>C: time bound, apply rules
    C->>D: conditional put
    D-->>C: ok / conflict (retry)
  end
  C->>C: sign
  C-->>V: 200 | 400 | 404 | 412 | 500
```

Order is fixed: store write succeeds **before** signing. Sign failure after write is safe (missed duty, no slashing).
