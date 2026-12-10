# 03 — Slashing Store

Model: **windowed history, one record per key per duty, one compare-and-swap per signature** (D15). Research and alternatives: [03b-slashing-store-research.md](./03b-slashing-store-research.md).

Two layers:

| Layer | Location | Content |
| --- | --- | --- |
| `SlashingProtection` | Signer, one implementation | Rules, time bound, boot floor, pruning, retry, in-memory floor |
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
- `get` reflects every acknowledged `put`.
- `serverTimeMs` comes from the backend over the signer-terminated TLS session, never from flags or the forwarder.
- Construction, connection, credentials and shutdown belong to the application. In a TEE the remote signer builds the backend on a transport from `platform.dial` (05).

## Backends

| Backend | `get` | `put` condition | `Version` | `serverTimeMs` | Notes |
| --- | --- | --- | --- | --- | --- |
| `memory` | Map | Map | Counter | Local clock | Tests only |
| `file` | Read file | Lock file + temp file + rename | SHA-256 of the value | Local clock | Dev, single signer, `--tee none` only |
| `s3` | `GetObject` | `PutObject` + `If-None-Match: *` / `If-Match: <etag>` | ETag | `Date` header | One general purpose bucket, one region |
| `dynamodb` | `GetItem`, `ConsistentRead` | `PutItem` + `attribute_not_exists(pk)` / `v = :expected` | Counter attribute `v` | `Date` header | No multi-writer global tables. Item ≤ 400 KB. |
| `postgres` | One `SELECT`: `clock_timestamp()`, `pg_is_in_recovery()`, record | `INSERT ... ON CONFLICT DO NOTHING` / `UPDATE ... WHERE version = $n` | Counter column | `clock_timestamp()` | Primary only: a standby is refused |

Per backend:

| Backend | Detail |
| --- | --- |
| all | Keys are `/`-separated segments of `[A-Za-z0-9._-]`; anything else is rejected. The application builds the client or connection and passes it in. |
| `file` | One file per key; the file content is the value. One signer per directory: `acquire()` claims it with `owner.lock` (instance, process id, pid, host), refreshed every second; a claim not refreshed for 5 s, or whose process is gone on this host, is taken over; a signer that finds another's claim stops writing and reports it. Per-record lock files hold pid and process id; with the directory claimed, any lock this process did not write is a leftover and is removed. |
| `s3` | One object per key, optional key prefix. `put` → null on `412`, on `409`, and on `NoSuchKey` for `If-Match`. `get` → absent only on `NoSuchKey` (a missing bucket is an error). |
| `dynamodb` | Table key schema `pk` (HASH, S) + `sk` (RANGE, S). Record item: `pk` = key, `sk` = `record`, `d` = value (B), `v` = version (N). `put` → null on `ConditionalCheckFailedException`. In the application: "`dynamodb` in the application", below. |
| `postgres` | Table `slashing_records(key text COLLATE "C" PRIMARY KEY, value bytea, version bigint)`. Single statements, autocommit, Read Committed. No driver import: any object with `query(text, values)`. |

`file` and `s3` versions are derived from the value. That is sound because record contents never repeat: every write adds an entry or raises `lowerBound`.

`now()` is not used for `postgres`: it is the transaction start time, not the current instant.

Unit tests run every backend against the same contract suite. `s3` and `dynamodb` run the real SDK against an in-memory service at the HTTP layer; `postgres` runs against a stand-in that does not parse SQL. `dynamodb` in the application also runs against DynamoDB Local (below). Not yet run against real services.

v1 order: `memory`, `file`, `dynamodb` (all three built in the application), then the rest.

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

## `dynamodb` in the application

Built in `@chainsafe/remote-signer` (`node/dynamodb.ts`, `node/dynamodbEndpoint.ts`). Bundle fields: 04. Flags, boot checks, IAM policy: 06 "DynamoDB store". Operator procedure: `docs/pages/remote-signer/dynamodb-store.md`.

| Subject | Rule |
| --- | --- |
| Tables | Two, always: `store.slashingTable` for the records, `store.historyTable` for the history (03c). One table for both is refused: in the bundle, by `bundle create`, by `createStores`, and at boot when `DescribeTable` gives both names the same `TableArn`. Names are compared without letter case: DynamoDB Local takes names that differ only in case for one table [D9]. |
| Why two | Decided 2026-11-24: the two kinds of data are not kept together, and their layouts are expected to differ. It also lets the access policy deny deleting and listing records by table, without a condition (06). |
| Layout today | Both tables have the key schema of the store classes, `pk` (HASH, S) + `sk` (RANGE, S). Records: `pk` = the key (`meta`, `block/..`, `attestation/..`), `sk` = `record`. History: `pk` = `history` for every item, `sk` = the segment name. Terraform owns both table definitions. |
| Creation | Tables and IAM by Terraform; the application-specific `meta` item by an administrator using `dynamodb meta-json` (06). The signer creates none of them. A missing table or `meta` refuses to start: a wrong or empty table must not become a second signing history. |
| Global tables | Refused at boot when `DescribeTable` lists replicas, in both consistency modes. |
| Client | One `DynamoDBClient` on `NodeHttpHandler` with the agents of `platform/transport.ts`. Every connection is `platform.dial`; TLS ends in the signer; the certificate must carry the endpoint's host name. |
| Endpoint | Always given to the client: bundle `endpoint`, else `https://dynamodb.<region>.<suffix>`. The store's agents dial that host and port and refuse any other. |
| Credentials | The bundle's static key, as an object. Never a credential provider, never `LaunchConfig.credentials` (04). |
| Environment | Every setting the SDK would read from `AWS_*` variables or the shared configuration files (`AWS_CONFIG_FILE`, `AWS_SHARED_CREDENTIALS_FILE`, `~/.aws`) is set in code [S1], `disableClockSkewCorrection` included: the SDK looks that one up when it signs, not when the client is built. A unit test watches every file read through `fs/promises` and finds none of those files opened; the same watch does catch a client with one setting left out. |
| Retries | 3 attempts, SDK `standard` mode. A repeated conditional write that already landed fails its condition; the signer re-reads and finds its own entry (rule 1). |
| Timeouts | Connect 3 s, request 5 s, per attempt. Measured: a dial that never returns fails boot after 9 s, a server that never answers after 15 s. While signing, `storeTimeoutMs` (02) applies first. |
| Shutdown | `release()` destroys the client and its agents. No connection is opened afterwards. |

Default endpoint suffix, by Region code [S2, D8]:

| Region starts with | Suffix |
| --- | --- |
| `us-`, `eu-`, `ap-`, `sa-`, `ca-`, `me-`, `af-`, `il-`, `mx-` (not `-iso`) | `amazonaws.com` |
| `cn-` | `amazonaws.com.cn` |
| `eusc-` | `amazonaws.eu` |
| other (`us-iso*`, `eu-isoe-*`) | None: `store.endpoint` required |

Only `amazonaws.com` Regions are in [D8]. `cn-` and `eusc-` come from the SDK's partition table alone. No default endpoint was connected to.

Global tables [D7]:

| Mode | AWS states | Decision |
| --- | --- | --- |
| MREC (default) | "Conditional writes evaluate the condition expression against the version of the item in the Region." Conflicts: "last writer wins". | Refused. Two signers in two Regions can both win one compare-and-swap. |
| MRSC | "Conditional writes always evaluate the condition expression against the latest version of an item." | Refused for now: 03d asks for a review first. |

Tests: unit tests against an in-memory DynamoDB behind a TLS server that verifies each request's Signature Version 4; the same server in front of DynamoDB Local 3.3.2 (`test/e2e-mainnet/dynamodbStore.test.ts`). DynamoDB Local differs from the service: no signature or policy check, no Regions or accounts, "Read operations are eventually consistent" [D9].

Not verified: the DynamoDB service itself; IAM evaluation of the policy in 06; behaviour when the signer's system clock is wrong (requests are signed with it); a VPC endpoint.

| # | Source. Fetched 2026-11-24. |
| --- | --- |
| D7 | DynamoDB Developer Guide, How global tables work — https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/V2globaltables_HowItWorks.html |
| D8 | AWS General Reference, DynamoDB endpoints and quotas — https://docs.aws.amazon.com/general/latest/gr/ddb.html |
| D9 | DynamoDB Developer Guide, DynamoDB local usage notes — https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.UsageNotes.html |
| S1 | Source read from the installed packages: `@aws-sdk/client-dynamodb` 3.1169.0 `dist-es/runtimeConfig.js`; `@smithy/core` 3.40.0 `endpoints/middleware-endpoint/{resolveEndpointConfig,adaptors/getEndpointFromInstructions,adaptors/getEndpointUrlConfig}.js`; `@smithy/node-http-handler` 4.14.2 `node-http-handler.js`, `set-connection-timeout.js`, `set-request-timeout.js`; `@aws-sdk/core` 3.981.0 `httpAuthSchemes/aws_sdk/resolveAwsSdkSigV4Config.js` |
| S2 | `@aws-sdk/core` 3.981.0 `client/util-endpoints/lib/aws/partitions.js`; `@aws-sdk/client-dynamodb` 3.1169.0 `dist-es/endpoint/bdd.js` |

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

`meta` binds a store to one network. `Signer.init()` rejects if `meta` is absent or differs from `network.genesisValidatorsRoot` (creation: Q3). `memory` and `file`: the remote signer creates it at boot. `dynamodb`: an administrator writes it and the signer refuses a table without it.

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

Time bound and boot floor apply before either duty table, including identical re-signs. Within each table, first match wins. Inside the window: exact protocol rules (as Lighthouse / Lodestar). Below it: lower bound (EIP-3076 minimal).

### Time bound (both duties)

`now` = lower endpoint of `clock.nowIntervalMs()` (02, 08), read in the same attempt. Slot and epoch start times from bundle `network`.

| Duty | Refuse if |
| --- | --- |
| Block | `startTimeMs(slot) > now + FUTURE_TOLERANCE_MS` |
| Attestation | `startTimeMs(firstSlot(targetEpoch)) > now + FUTURE_TOLERANCE_MS` |

Prevents a forged far-future message from locking a key or creating a latent surround vote.

### Boot floor (both duties)

Capture one validated `clock.nowIntervalMs()` during `Signer.init()`, before accepting requests:

```text
bootSlot = floor((boot.latestMs + FUTURE_TOLERANCE_MS - genesisTimeMs) / SLOT_DURATION_MS)
bootEpoch = floor(bootSlot / SLOTS_PER_EPOCH)
```

| Duty / case | Rule |
| --- | --- |
| Block | Refuse `slot <= bootSlot`. |
| Attestation | Refuse `target <= bootEpoch` or `source < bootEpoch`. |
| Identical re-sign | Same refusal, even if the store has the exact root. |
| Pre-genesis | No floor only if `boot.latestMs + FUTURE_TOLERANCE_MS < genesisTimeMs`; within the tolerance window, slot/epoch 0 can already have been signed and must be fenced. |
| Unavailable / invalid boot interval | `Signer.init()` rejects with `TIME_UNAVAILABLE`; no usable signer. Recovery requires a new initialization. |
| Scope | Every `Signer`, including `SystemClock` / `--tee none` and embedded use. No opt-out or operator bypass. |
| Refusal | `BOOT_FLOOR_REFUSED`, with `bootSlot` and `bootEpoch` metadata; no write. API: HTTP 412, existing `signer_sign_requests_total` result label. |
| Lifetime | Immutable, all keys including keys loaded later; independent of store contents. Existing per-key in-memory floors remain. |
| Liveness | Blocks resume after `bootSlot`; attestations need target above and justified source **at least** `bootEpoch`. Usually about two epochs with progressing justification; unbounded otherwise, including a fleet restart that prevents justification from progressing. |

Safety argument (same network, correct prior signers obeying the time bound, intervals containing true time):
prior duty start `<= prior.earliestMs + tolerance <= true boot time + tolerance <= boot.latestMs + tolerance`.
Thus every prior block slot is `<= bootSlot`, and every prior attestation has `source <= target <= bootEpoch`.
New slots/targets are strictly greater, excluding double proposals/votes and an old vote surrounding a new one;
new `source >= bootEpoch >= old source` excludes a new vote surrounding an old one (strict source inequality).
Consensus predicates: [proposer slashings][consensus-proposer], [attestation slashability][consensus-attester].

This fence covers pre-boot authorizations, including delayed signature completion. Post-boot authorizations
still depend on the store and live per-key floor; see [03d](./03d-storage-considerations.md#in-memory-rollback-floor).
Defaults and remaining recovery work: [TODO 47](../../TODO.md).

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
  /** Throws SIGNING_REFUSED | BOOT_FLOOR_REFUSED | EARLY_SIGNING_ATTEMPT | STORE_UNAVAILABLE | STORE_CORRUPTED | TIME_UNAVAILABLE */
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
at init: capture bootSlot and bootEpoch from the validated upper endpoint + tolerance, or fail
floor[key] = highest (slot | targetEpoch), entries and lowerBound included, this signer has read or written
loop (max 3 attempts):
  {record} = store.get(key)
  if high(record) < floor[key]: throw STORE_CORRUPTED        # rollback detected
  floor[key] = high(record)
  now = clock.nowIntervalMs().earliestMs                     # synchronous; TIME_UNAVAILABLE on failure
  if time bound fails: throw EARLY_SIGNING_ATTEMPT
  if boot floor fails: throw BOOT_FLOOR_REFUSED              # includes identical re-signs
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

[consensus-proposer]: https://ethereum.github.io/consensus-specs/specs/phase0/beacon-chain/#proposer-slashings
[consensus-attester]: https://ethereum.github.io/consensus-specs/specs/phase0/beacon-chain/#is_slashable_attestation_data
