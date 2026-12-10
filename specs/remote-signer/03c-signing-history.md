# 03c — Signing History

Append-only log of every slashable signature, for audit and complete EIP-3076 export (D17).

- **Not authoritative.** Safety comes only from the records in [03](./03-slashing-store.md). History is never read when deciding to sign.
- **Off the hot path.** The signature is returned before history is written.
- **Best effort.** A history failure never fails or delays a signature.

## Segments

History is stored as segments. Every segment is a complete, valid EIP-3076 interchange file (format version 5).

Name:

```
history/<epoch, 10 digits>/<instanceId>-<seq, 4 digits>.json
```

| Part | Meaning |
| --- | --- |
| `epoch` | Epoch of the entries in the segment: epoch of a block's slot, target epoch of an attestation |
| `instanceId` | 16 hex chars, random per signer process |
| `seq` | Counter per `(epoch, instanceId)`, starts at 0. Chosen by the store in `append`. |

Names sort by epoch. Two signers never collide. A segment holds entries of one epoch only.

Content:

```json
{
  "metadata": {
    "interchange_format_version": "5",
    "genesis_validators_root": "0x.."
  },
  "data": [
    {
      "pubkey": "0x..",
      "signed_blocks": [{"slot": "81952", "signing_root": "0x.."}],
      "signed_attestations": [{"source_epoch": "2290", "target_epoch": "3007", "signing_root": "0x.."}]
    }
  ]
}
```

One `data` element per pubkey that signed in the segment, sorted by pubkey. `signed_blocks` sorted by slot, `signed_attestations` by target epoch then source epoch. `signing_root` always present.

## Write path

```mermaid
sequenceDiagram
  participant C as Signer
  participant D as Slashing store
  participant H as History store
  C->>D: conditional put (03)
  D-->>C: ok
  C->>C: sign, append entry to buffer
  C-->>C: return signature
  Note over C,H: later, every HISTORY_FLUSH_INTERVAL_MS
  C->>H: append(segment)
```

1. After a rule result `allow, write` and a successful `put`, the entry is appended to an in-memory buffer. `allow, no write` (identical re-sign) adds nothing.
2. Every `HISTORY_FLUSH_INTERVAL_MS`, a non-empty buffer is grouped by epoch and appended as one segment per epoch, oldest epoch first. Buffer order is not assumed. Only one flush runs at a time.
3. Append failure: stop, keep the unwritten entries, retry at the next flush. Entries are merged into the next segment of their epoch.
4. Buffer above `HISTORY_BUFFER_MAX` entries: drop oldest, count in `signer_history_dropped_total`.
5. `close()`: one final flush, 5 s timeout.

| Constant | Value |
| --- | --- |
| `HISTORY_FLUSH_INTERVAL_MS` | 12000 |
| `HISTORY_BUFFER_MAX` | 100000 |
| `HISTORY_PRUNE_INTERVAL_MS` | 3600000 |

Gap: a crash loses at most the unflushed buffer (one flush interval). Not safety relevant.

## Expiry

- `retentionDays = 0` → keep forever (default).
- `retentionDays > 0` → every `HISTORY_PRUNE_INTERVAL_MS` the signer lists segments in name order and removes those with `epoch < currentEpoch - retentionEpochs` (`currentEpoch` from store time, 03; segment `epoch` is the epoch signed for, not the time of signing). Stops at the first segment inside the retention.
- `retentionEpochs` = `retentionDays` converted with the bundle chain config.
- Set by launch flag (06). Flags are untrusted, but this one can only shorten an audit log; it cannot affect signing.
- Alternative: leave `retentionDays = 0` and use the backend's native expiry (S3 lifecycle rule on `history/`, DynamoDB TTL).

## Interface

Separate from `ISlashingStore`, so the authoritative interface stays `get` / conditional `put` with no delete.

```ts
interface IHistoryStore {
  /**
   * Store `value` as the next segment of `(epoch, instanceId)`; returns its name.
   * `seq` = highest existing `seq` of that epoch and instance + 1, or 0.
   * Create-only: never overwrites, throws if the name exists.
   */
  append(epoch: Epoch, instanceId: string, value: Uint8Array): Promise<string>;
  /** Names in ascending order */
  list(): AsyncIterable<string>;
  read(name: string): Promise<Uint8Array>;
  remove(name: string): Promise<void>;
}
```

| Backend | `append`: find highest `seq` | `append`: create-only write | `list` | `remove` |
| --- | --- | --- | --- | --- |
| `memory` | Scan keys | Map | Sorted keys | Delete |
| `file` | Read directory `history/<epoch>/` | Open with `wx` (exclusive create) + fsync | Walk `history/`, sort by bytes | Delete file |
| `s3` | `ListObjectsV2`, prefix `history/<epoch>/<instanceId>-` | `PutObject` + `If-None-Match: *` | `ListObjectsV2`, prefix `history/`, continuation tokens | `DeleteObject` |
| `dynamodb` | `Query` `pk = history AND begins_with(sk, prefix)`, descending, limit 1, consistent | `PutItem` + `attribute_not_exists(pk)` | `Query` on `pk = history`, consistent, paged | `DeleteItem` |
| `postgres` | `SELECT name ... WHERE name >= $1 AND name < $2 ORDER BY name DESC LIMIT 1` | `INSERT ... ON CONFLICT DO NOTHING RETURNING name` | Keyset pages of 1000, `ORDER BY name` | `DELETE` |

- `remove` of a missing name is not an error. `read` of a missing name throws.
- Names compare by byte value in every backend (`COLLATE "C"` in `postgres`).
- `s3`: general purpose buckets only; directory buckets do not list in key order.
- `dynamodb`: history item `pk` = `history`, `sk` = name, `d` = value, in the history table. Every segment is under one partition key value; a layout made for a table of its own would spread them (for example `pk` = epoch). Not changed: it is the store class's layout. A segment above the 400 KB item limit is rejected by `append`. Open: a long store outage merges up to `HISTORY_BUFFER_MAX` entries of one epoch into one segment, which can exceed that limit; needs a cap on entries per segment.
- `postgres`: table `signing_history(name text COLLATE "C" PRIMARY KEY, value bytea)`.

`seq` selection does not race: an `instanceId` belongs to one signer process, and that process runs one flush at a time. The create-only write is the backstop: if an append that timed out lands late on the same name, the newer append fails and is retried at the next flush.

`Signer` receives a connected `IHistoryStore`, or none to disable history (02). The remote signer uses the same store and credentials as `ISlashingStore`. Recommended access policy for the signer's credential: delete allowed only under `history/`. `dynamodb`: the history has a table of its own, never the records' table (03); the policy of 06 "DynamoDB store" allows `Query` and `DeleteItem` on that table only.

## Reading and export

Reading history needs no running signer and no secret keys.

- Grant auditors a separate **read-only** store credential.
- `remote-signer history export` (06) runs on any machine with that credential:
  1. Read all segments; merge by pubkey; dedupe by slot / target epoch.
  2. Read `block/<pubkey>` and `attestation/<pubkey>` (03); add their entries, plus one synthetic entry at each `lowerBound`.
  3. Write one EIP-3076 file.
- Step 2 makes the export safe to import elsewhere even when history has gaps or has expired: it always covers the authoritative state.

## Cost

- 1 object per signer per flush interval per epoch signed for, only when something was signed. Usually one epoch per flush: ≈ 7,200 segments / day / signer.
- 1 extra read per append to find the highest `seq`.
- 1000 keys: ~31 attestation entries per segment ≈ 5 KiB.
