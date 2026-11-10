# 03 — Slashing Store

Two layers:

| Layer | Location | Content |
| --- | --- | --- |
| `SlashingProtection` | Core, one implementation | Rules, retry, in-memory floor |
| `SlashingStore` | Core, one implementation per backend | Dumb versioned key-value with compare-and-swap |

Backends hold no slashing logic. Adding a backend = implementing 4 methods.

## Backend interface

```ts
/** Opaque backend version token (S3 ETag, DynamoDB version attr, SQL version column) */
type Version = string;

interface StoreRecord {
  value: Uint8Array;
  version: Version;
}

interface SlashingStore {
  init(): Promise<void>;
  close(): Promise<void>;
  /** Strongly consistent read. null if absent. */
  get(key: string): Promise<StoreRecord | null>;
  /**
   * Atomic conditional write.
   * expected = null    → write only if key is absent
   * expected = Version → write only if current version equals expected
   * Returns new version, or null on condition failure. Throws on any other error.
   */
  put(key: string, value: Uint8Array, expected: Version | null): Promise<Version | null>;
}
```

Backend requirements:

- `put` is linearizable per key.
- `get` reflects every acknowledged `put`.
- Outbound connections use `platform.dial` (05) so TLS terminates in the core.

## Backends

| Backend | `get` | `put` condition | Notes |
| --- | --- | --- | --- |
| `memory` | Map | Map | Tests only |
| `file` | Read file | Lock + rename | Dev, single signer, `--tee none` only |
| `s3` | `GetObject` | `PutObject` with `If-None-Match: *` / `If-Match: <etag>` | Single bucket, one region |
| `dynamodb` | `GetItem`, `ConsistentRead` | `PutItem` + `ConditionExpression` on version | No multi-writer global tables |
| `postgres` | `SELECT` | `INSERT ... ON CONFLICT DO NOTHING` / `UPDATE ... WHERE version = $n` | Writes to primary only |

v1 order: `memory`, `file`, then one cloud backend (TBD), then the rest.

## Keys and values

| Key | Value (JSON, UTF-8) |
| --- | --- |
| `meta` | `{"version":1,"genesisValidatorsRoot":"0x.."}` |
| `block/<pubkey>` | `{"slot":"123","signingRoot":"0x.."}` |
| `attestation/<pubkey>` | `{"sourceEpoch":"10","targetEpoch":"11","signingRoot":"0x.."}` |

Numbers as decimal strings. `<pubkey>` = 0x-hex lowercase.

`meta` binds a store to one network. Core refuses to start if `meta` is absent or differs from the bundle (creation: Q3).

## Rules (high-watermark, Q2)

Block, request `(slot, signingRoot)`, record `r`:

| Condition | Result |
| --- | --- |
| no record | allow, write |
| `slot > r.slot` | allow, write |
| `slot == r.slot && signingRoot == r.signingRoot` | allow, no write |
| otherwise | refuse |

Attestation, request `(source, target, signingRoot)`, record `r`:

| Condition | Result |
| --- | --- |
| `source > target` | refuse |
| no record | allow, write |
| `source >= r.sourceEpoch && target > r.targetEpoch` | allow, write |
| `source == r.sourceEpoch && target == r.targetEpoch && signingRoot == r.signingRoot` | allow, no write |
| otherwise | refuse |

Prevents double proposal, double vote, surround vote in both directions. Stricter than the protocol requires: an out-of-order older duty is refused.

## Algorithm

```ts
interface SlashingProtection {
  checkAndSetBlock(pubkey: PubkeyHex, slot: Slot, signingRoot: Root): Promise<void>; // throws SLASHING_REFUSED | STORE_UNAVAILABLE
  checkAndSetAttestation(pubkey: PubkeyHex, source: Epoch, target: Epoch, signingRoot: Root): Promise<void>;
}
```

```
floor = in-memory map key → highest record this core has written or read
loop (max 3 attempts):
  rec = store.get(key)
  if rec older than floor[key]: throw STORE_UNAVAILABLE   # rollback detected
  decision = rule(request, rec)
  refuse      → throw SLASHING_REFUSED
  allow/no-write → return
  allow/write → v = store.put(key, newValue, rec?.version ?? null)
                v != null → floor[key] = newValue; return
                v == null → continue                     # lost race, re-evaluate
throw STORE_UNAVAILABLE
```

- Every store error or timeout → `STORE_UNAVAILABLE`. Never sign on uncertainty.
- Store timeout: 2 s per call (configurable in bundle).
- Per-key in-process mutex so one core never races itself.

## Cost

- Slashable signature = 1 `get` + 1 `put`.
- 1000 keys → ~31 attestations/slot + rare blocks. No batching needed for v1.
- Later optimisation: skip `get` using cached version; fall back to `get` on conflict.

## EIP-3076

- Import: per key, set watermarks to max slot / max source / max target of the interchange. Never lowers an existing record.
- Export: emit one synthetic block and attestation per key at the watermark.
- Trigger: Q3.
