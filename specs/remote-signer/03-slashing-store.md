# 03 — Slashing Store

Model: **windowed history, one record per key per duty, one compare-and-swap per signature** (D15). Research and alternatives: [03b-slashing-store-research.md](./03b-slashing-store-research.md).

Two layers:

| Layer | Location | Content |
| --- | --- | --- |
| `SlashingProtection` | Signer, one implementation | Rules, time bound, pruning, retry, in-memory floor |
| `ISlashingStore` | Signer, one implementation per backend | Dumb versioned key-value with compare-and-swap |

Backends hold no slashing logic. Adding a backend = implementing 2 methods.

`Signer` receives a connected `ISlashingStore` (02). It does not choose, create, connect or close it.

## Backend interface

```ts
/** Opaque backend version token (S3 ETag, DynamoDB version attr, SQL version column) */
type Version = string;

interface StoreRecord {
  value: Uint8Array;
  version: Version;
}

interface StoreRead {
  /** null if key is absent */
  record: StoreRecord | null;
  /** Backend server time, unix ms. Source per backend below. */
  serverTimeMs: number;
}

interface ISlashingStore {
  /** Strongly consistent read */
  get(key: string): Promise<StoreRead>;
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
- `get` reflects every acknowledged `put`. Every returned record must also be durable under the
  configured failover policy, including records whose original writer never received acknowledgment.
  Identical re-signs can authorize a signature from this read alone.
- `serverTimeMs` comes from the backend over the signer-terminated TLS session, never from flags or the forwarder.
- Construction, connection, credentials and shutdown belong to the application. In a TEE the remote signer builds the backend on a transport from `platform.dial` (05).

## Backends

| Backend | `get` | `put` condition | `Version` | `serverTimeMs` | Notes |
| --- | --- | --- | --- | --- | --- |
| `memory` | Map | Map | Counter | Local clock | Tests only |
| `file` | Read file | Lock file + temp file + rename | SHA-256 of the value | Local clock | Dev, single signer, `--tee none` only |
| `s3` | `GetObject` | `PutObject` + `If-None-Match: *` / `If-Match: <etag>` | ETag | `Date` header | One general purpose bucket, one region |
| `dynamodb` | `GetItem`, `ConsistentRead` | `PutItem` + `attribute_not_exists(pk)` / `v = :expected` | Counter attribute `v` | `Date` header | No multi-writer global tables. Item ≤ 400 KB. |
| `postgres` | Reassert row in a synchronous transaction; return record and `clock_timestamp()` after commit | `INSERT ... ON CONFLICT DO NOTHING` / `UPDATE ... WHERE version = $n` | Counter column | `clock_timestamp()` | Primary only: a standby is refused |

Per backend:

| Backend | Detail |
| --- | --- |
| all | Keys are `/`-separated segments of `[A-Za-z0-9._-]`; anything else is rejected. The application builds the client or connection and passes it in. |
| `file` | One file per key; the file content is the value. Lock file holds the owner pid; a lock whose owner no longer exists is removed. |
| `s3` | One object per key, optional key prefix. `put` → null on `412`, on `409`, and on `NoSuchKey` for `If-Match`. `get` → absent only on `NoSuchKey` (a missing bucket is an error). |
| `dynamodb` | Table key schema `pk` (HASH, S) + `sk` (RANGE, S). Record item: `pk` = key, `sk` = `record`, `d` = value (B), `v` = version (N). `put` → null on `ConditionalCheckFailedException`. |
| `postgres` | Table `slashing_records(key text COLLATE "C" PRIMARY KEY, value bytea, version bigint)`. Read Committed transactions on an exclusively checked-out pool connection. No driver import: `PgPool`/`PgSession` include query, notice/error events and release. History still accepts `PgQueryable`. |

### PostgreSQL durability boundary

The adapter requires native synchronous replication: non-empty `synchronous_standby_names`, `fsync=on`
and `full_page_writes=on`. Each operation checks out a dedicated session, starts a Read Committed
transaction and sets `synchronous_commit=on` and `client_min_messages=warning` locally. Results are
withheld until COMMIT finishes without a server notice or connection error. Any ambiguous session is
destroyed. Cancellation of a replication wait can produce a WARNING and a successful COMMIT response;
treating only rejected queries as failures is insufficient.

For an existing record, `get` executes `UPDATE ... SET value = value ... RETURNING value, version`.
This emits WAL and waits for synchronous commit without changing the logical record or version. It
makes a visible but not replicated reservation durable before the generic identical-retry path can
sign. Absent reads do not authorize signing; a following create must itself commit durably. Row locking
and Read Committed rechecks preserve concurrent CAS semantics. This adds writes to reads and must be
included in capacity planning; the slashing role already needs UPDATE permission.

Database administration must preserve synchronous replication, safe promotion and fencing. A count of
connected replicas is not a substitute. The adapter cannot protect against an administrator disabling
replication after the configuration check. Managed services using storage-level replication rather than
PostgreSQL synchronous standbys need separate qualification; an empty standby setting is rejected,
including on an otherwise Multi-AZ service. No silent local-durability override is provided.

Regression coverage includes unit tests and the opt-in real-server cancellation test in
`packages/signer/test/e2e/postgresDurability.test.ts`. Multi-host promotion remains part of the AWS
acceptance run in [11](./11-aws-deployment.md).

`file` and `s3` versions are derived from the value. That is sound because record contents never repeat: every write adds an entry or raises `lowerBound`.

`now()` is not used for `postgres`: it is the transaction start time, not the current instant.

Unit tests run every backend against the same contract suite. `s3` and `dynamodb` run the real SDK against an in-memory service at the HTTP layer; `postgres` contract tests use a stand-in that does not parse SQL. The opt-in PostgreSQL cancellation regression also runs against a real server; cloud services and multi-host failover remain unverified.

v1 order: `memory`, `file`, then one cloud backend (TBD), then the rest.

Packaging: same package as `Signer`. Each backend implementation is its own file and its own entry point, so an application loads only the backend (and its SDK) it uses.

| Source folder | Holds |
| --- | --- |
| `slashingStore/` | `ISlashingStore` interface, `SlashingStore` wrapper (timeouts, error mapping), `initSlashingStore` |
| `slashingStore/stores/` | One `ISlashingStore` implementation per backend |
| `historyStore/` | `IHistoryStore` interface (03c), `HistoryStore` (buffer, flush, prune) |
| `historyStore/stores/` | One `IHistoryStore` implementation per backend |

| Entry point | Exports |
| --- | --- |
| `@lodestar/signer` | `Signer`, interfaces, `memory` backends |
| `@lodestar/signer/slashingStore/stores/<backend>` | `ISlashingStore` for `file`, `s3`, `dynamodb`, `postgres` |
| `@lodestar/signer/historyStore/stores/<backend>` | `IHistoryStore` for `file`, `s3`, `dynamodb`, `postgres` |

## Keys and values

| Key | Value |
| --- | --- |
| `meta` | `MetaRecord` |
| `block/<pubkey>` | `BlockRecord` |
| `attestation/<pubkey>` | `AttestationRecord` |

`<pubkey>` = 0x-hex lowercase. Values are UTF-8 JSON; epochs and slots as decimal strings, roots as 0x-hex.

```ts
interface MetaRecord {
  version: 1;
  genesisValidatorsRoot: Root;
}

interface BlockEntry {
  slot: Slot;
  /** Zero root = signed something unknown at this slot; never matches */
  signingRoot: Root;
}

interface BlockRecord {
  /** Refuse slot <= lowerBound. null = no bound. */
  lowerBound: Slot | null;
  /** Ascending by slot, unique slot, length <= BLOCK_WINDOW */
  entries: BlockEntry[];
}

interface AttestationEntry {
  sourceEpoch: Epoch;
  targetEpoch: Epoch;
  /** Zero root = signed something unknown at this target; never matches */
  signingRoot: Root;
}

interface AttestationRecord {
  /** Refuse source < lowerBound.sourceEpoch or target <= lowerBound.targetEpoch. null = no bound. */
  lowerBound: {sourceEpoch: Epoch; targetEpoch: Epoch} | null;
  /** Ascending by targetEpoch, unique targetEpoch, length <= ATTESTATION_WINDOW */
  entries: AttestationEntry[];
}
```

| Constant | Value |
| --- | --- |
| `BLOCK_WINDOW` | 8 |
| `ATTESTATION_WINDOW` | 64 |
| `FUTURE_TOLERANCE_MS` | 2000 |

`meta` binds a store to one network. `Signer.init()` rejects if `meta` is absent or differs from `network.genesisValidatorsRoot` (creation: Q3).

`meta` errors, in `initSlashingStore` (create) and `Signer.init()` (verify):

| Case | Code |
| --- | --- |
| Store `get` / `put` fails or times out | `STORE_UNAVAILABLE` |
| `meta` exists but cannot be parsed | `STORE_CORRUPTED` |
| `meta` is absent at `Signer.init()` | `INTERNAL` |
| `meta` is for a different `genesisValidatorsRoot` | `INTERNAL` |
| Create-only `put` reports that `meta` exists, but `get` finds none | `INTERNAL` |

The last three are not transient: retrying cannot fix a wrong, missing or contradictory `meta`.

## Rules

Evaluated top to bottom; first match wins. Inside the window: exact protocol rules (as Lighthouse / Lodestar). Below it: lower bound (EIP-3076 minimal).

### Time bound (both duties)

`now` = lower endpoint of `clock.nowIntervalMs()` (02, 08), read in the same attempt. Slot and epoch start times from bundle `network`.

| Duty | Refuse if |
| --- | --- |
| Block | `startTimeMs(slot) > now + FUTURE_TOLERANCE_MS` |
| Attestation | `startTimeMs(firstSlot(targetEpoch)) > now + FUTURE_TOLERANCE_MS` |

Prevents a forged far-future message from locking a key or creating a latent surround vote.

### Block — request `(slot, signingRoot)`, record `r`

| # | Condition | Result |
| --- | --- | --- |
| 1 | entry `e` with `e.slot == slot` and `e.signingRoot == signingRoot` (non-zero) | allow, no write |
| 2 | entry `e` with `e.slot == slot` | refuse (double proposal) |
| 3 | `r.lowerBound != null && slot <= r.lowerBound` | refuse |
| 4 | otherwise | allow, write |

### Attestation — request `(source, target, signingRoot)`, record `r`

| # | Condition | Result |
| --- | --- | --- |
| 1 | `source > target` | refuse |
| 2 | entry `e` with `e.targetEpoch == target`, `e.sourceEpoch == source`, `e.signingRoot == signingRoot` (non-zero) | allow, no write |
| 3 | entry `e` with `e.targetEpoch == target` | refuse (double vote) |
| 4 | `r.lowerBound != null && (source < r.lowerBound.sourceEpoch \|\| target <= r.lowerBound.targetEpoch)` | refuse |
| 5 | entry `e` with `source < e.sourceEpoch && e.targetEpoch < target` | refuse (new surrounds previous) |
| 6 | entry `e` with `e.sourceEpoch < source && target < e.targetEpoch` | refuse (previous surrounds new) |
| 7 | otherwise | allow, write |

### Write + prune

1. Insert the new entry, keep order.
2. While `entries.length > WINDOW`: remove the first (lowest) entry `p`, then raise the bound:
   - Block: `lowerBound = max(lowerBound, p.slot)`.
   - Attestation: `lowerBound.sourceEpoch = max(.., p.sourceEpoch)`, `lowerBound.targetEpoch = max(.., p.targetEpoch)`.
3. `lowerBound` never decreases.

Safety of pruning: recorded history is surround-free, so every pruned entry has `source <=` every kept entry's source. Refusing `source < max pruned source` and `target <= max pruned target` therefore excludes double votes with, and surrounds of or by, every pruned entry.

## Algorithm

```ts
class SlashingProtection {
  /** Throws SIGNING_REFUSED | EARLY_SIGNING_ATTEMPT | STORE_UNAVAILABLE | STORE_CORRUPTED | TIME_UNAVAILABLE */
  checkAndSetBlock(pubkey: PubkeyHex, slot: Slot, signingRoot: Root): Promise<CheckAndSetResult>;
  checkAndSetAttestation(pubkey: PubkeyHex, source: Epoch, target: Epoch, signingRoot: Root): Promise<CheckAndSetResult>;
  /** Read-only. Throws STORE_UNAVAILABLE | STORE_CORRUPTED. */
  hasAttestedInEpoch(pubkey: PubkeyHex, epoch: Epoch): Promise<AttestedStatus>;
}

interface CheckAndSetResult {
  /** true: this call wrote a new entry (compare-and-swap succeeded). false: an identical entry already existed. */
  wrote: boolean;
}

enum AttestedStatus {
  no = 0,
  yes = 1,
  /** Epoch is below the record's window */
  unknown = 2,
}
```

`hasAttestedInEpoch`, record `r` from one `get` (no write, no time bound):

| # | Condition | Result |
| --- | --- | --- |
| 1 | entry `e` with `e.targetEpoch == epoch` | `yes` |
| 2 | `r.lowerBound != null && epoch == r.lowerBound.targetEpoch` | `yes` |
| 3 | `r.lowerBound != null && epoch < r.lowerBound.targetEpoch` | `unknown` |
| 4 | otherwise (including no record) | `no` |

Sign path:

```
floor[key] = highest (slot | targetEpoch), entries and lowerBound included, this signer has read or written
loop (max 3 attempts):
  {record} = store.get(key)
  if high(record) < floor[key]: throw STORE_CORRUPTED        # rollback detected
  floor[key] = high(record)
  now = clock.nowIntervalMs().earliestMs                     # synchronous; TIME_UNAVAILABLE on failure
  if time bound fails: throw EARLY_SIGNING_ATTEMPT
  decision = rule(request, record)
  refuse         → throw SIGNING_REFUSED
  allow/no-write → return {wrote: false}
  allow/write    → v = store.put(key, prune(insert(record, request)), record?.version ?? null)
                   v != null → floor[key] = high(new record); return {wrote: true}
                   v == null → continue                      # lost race, re-evaluate
throw STORE_UNAVAILABLE
```

- Every store error or timeout → `STORE_UNAVAILABLE`. Never sign on uncertainty.
- The clock (08) is read synchronously before each CAS attempt, without clock I/O. A failed clock read causes no write and returns `TIME_UNAVAILABLE`. `serverTimeMs` of the read is not a signing input; it only feeds a `StoreClock`, if that is the injected clock.
- Rollback detected → `STORE_CORRUPTED`.
- Store timeout: `storeTimeoutMs` per call, default 2 s (02).
- One in-process lock per record key (`block/<pubkey>`, `attestation/<pubkey>`), as a queue of waiting calls in call order (`LockQueue`; same effect as Lodestar's `checkAndInsert*` promise chain): the `get` / `put` loop for a record runs one request at a time, so the floor always sees that record's reads and writes in order. Different records run concurrently. Compare-and-swap remains the guarantee across signers.
- The lock is released when the request ends, including on a store timeout.
- A record that fails to parse or violates its invariants (order, uniqueness, window size) → `STORE_CORRUPTED`.

Two signers, same duty: both read, one `put` wins. The loser re-reads and hits rule 1 or 2 (same data → allow, no write; different data → refuse).

## Cost

- Slashable signature = 1 `get` + 1 `put`. History write (03c) is asynchronous and batched.
- Attestation record ≈ 7 KiB JSON at a full window; block record < 1 KiB.
- 1000 keys → ~31 attestations/slot + rare blocks. No batching needed for v1.
- Later optimisation: skip `get` using a cached record + version; needs a separate time source.

## EIP-3076

- Import, per key: merge interchange entries into the record. Same slot / target with a different or missing root → keep one entry with zero root (and the higher source). Then prune to the window; `lowerBound` never decreases.
- Export, per key: all entries, plus one synthetic entry at `lowerBound` if set. Complete history: [03c](./03c-signing-history.md).

Own class, not part of `Signer`. The application owns the store, so the application runs import and export against it.

```ts
class SlashingInterchange {
  constructor(opts: {store: ISlashingStore; genesisValidatorsRoot: Root});
  /** Rejects if the file's genesis_validators_root differs. Writes with compare-and-swap, same retry as the sign path. */
  import(interchange: Interchange): Promise<void>;
  /** One `data` element per pubkey; keys without records are included with empty lists */
  export(pubkeys: PubkeyHex[]): Promise<Interchange>;
}
```

Uses the same record format and pruning as `SlashingProtection`. When it is called: the application (Q3).
