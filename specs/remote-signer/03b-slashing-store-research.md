# 03b — Slashing Store: Research and Decision Record

Background for [03-slashing-store.md](./03-slashing-store.md). Not normative.

## Problem

N active signers share one slashing store (D5). Requirements:

| # | Requirement |
| --- | --- |
| R1 | No double proposal, double vote or surround vote, across all signers |
| R2 | Check + record is atomic across processes |
| R3 | Works on S3, DynamoDB and SQL (D10) |
| R4 | Untrusted host cannot cause a slashable signature or lock a key permanently |
| R5 | Bounded storage per key |
| R6 | EIP-3076 import / export |

## Survey

Read on 2026-11-10.

| Implementation | Model | Storage | Stored per key | Surround check | Pruning | Atomicity | HA |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Lodestar | Full history | LevelDB | Block per slot; attestation per target; min/max span entries; lower bound | Span tables, 4096-epoch lookback | None (TODO) | In-process promise chain per pubkey | No |
| Lighthouse | Full history | SQLite | Row per block, row per attestation, signing root | SQL over rows | Yes; oldest rows act as lower bound | Exclusive transaction + file lock | No |
| Nimbus | Full history, pruned by default | SQLite | Row per block, row per attestation | SQL over rows | After finalization (low-watermark mode) | SQLite transaction | No |
| Prysm complete | Full history | BoltDB | Source→targets, target→sources, target→root, lowest / highest signed | Bucket iteration | Cutoff below highest epoch | Read txn check; batched writes | No |
| Prysm minimal | Watermark | YAML file per key | Latest slot, source, target | — | — | In-process lock | No |
| Teku | Watermark | YAML file per key | Slot, source, target; no root | — | — | In-process lock, synced write | No |
| Dirk | Watermark | Badger | Slot; source, target; no root | — | — | In-process lock per pubkey | Threshold signing; state per instance |
| Lido tee-signer | Watermark, commit-ahead | Append-only object log (S3 / GCS / Azure) | Highest slot, source, target (per validator or per device); last attestation root | — | Object retention | Conditional create; single writer | Threshold signing; log per signer |

### Details that shaped the design

| Source | Detail |
| --- | --- |
| Lodestar | `checkAttestation` and `insertAttestation` are separate DB calls; comment requires "the same (exclusive) transaction". Only an in-memory mutex provides it. |
| Lodestar | Rejects any source below the span lookback of the latest attestation; cites the minimal strategy as formally proven safe. |
| Lodestar | Interchange import rejects targets more than one epoch past the current epoch. |
| Lighthouse | Pruning keeps the newest rows; `MIN(source)`, `MIN(target)`, `MIN(slot)` of what remains become the lower bound. |
| Lighthouse | Interchange import collapses each key to its maxima. |
| Prysm | Ships both EIP-3076 modes behind one interface. |
| Dirk | No signing root → identical re-sign is refused. No future-epoch check found. |
| tee-signer | Write before sign: mark record created with `If-None-Match: *` before signing. |
| tee-signer | Raise ahead: next epoch's mark written at slot 24, keeping the store off the signing path. Requires a single writer. |
| tee-signer | Second instance claiming the log makes the first stop signing (not active-active). |
| tee-signer | Records hash-chained and signed with an enclave-only key; bucket must have compliance-mode object lock. |
| tee-signer | Trusted clock (NTS or HTTPS `Date` quorum); refuses targets / slots beyond clock + margin. Restart floor raises marks to the clock epoch on load. |

## Findings

1. Both models are standard: EIP-3076 "complete" and "minimal".
2. Full history is more permissive, not safer. It allows out-of-order duties and identical re-signs of older data, and keeps an audit trail.
3. Every full-history client is a hybrid: exact rules over kept rows, watermark rule below the oldest kept row.
4. Every implementation gets atomicity from a single process or a single writer. None shares a store between active signers.
5. Dirk and tee-signer reach HA through threshold signing with private state per signer. Excluded here (D5, post-quantum).
6. Far-future requests are a hazard under every model (below).

## Far-future attack

Host forges a request with a far-future slot or target epoch.

| Model | Effect if signed |
| --- | --- |
| Watermark | Mark jumps; every real duty refused until that time |
| Full history | Recorded vote surrounds every later honest vote; all refused |
| Any | The signature exists. An attestation with old source + far target makes later honest votes slashable if published. |

Conclusion: the message must never be signed. Needs a time bound from a clock the host cannot set. Chosen source: the store's own server time over core-terminated TLS (same trust root as the store, one fresh sample per slashable signature). Alternatives: enclave clock (TEE-specific, unverified), NTS (extra dependency in the TEE).

Residual: host can spend the current slot / epoch duty with a garbage message. Equivalent to dropping requests (out of scope).

## Non-finality and long reorgs

Question raised in review: should history be kept back to the last finalized epoch (Nimbus) so surround votes are judged exactly after a long reorg?

Claim: for any new target above the lower bound, D gives the same answer as unbounded history. Pruning loses nothing.

Argument:

1. Target epoch = epoch of the attestation slot = wall clock. Fork choice does not change it. After a reorg of any depth, the next target is still higher than every signed target.
2. A vote with the highest target cannot be surrounded. It surrounds an earlier vote `e` iff `source < e.sourceEpoch`.
3. So the exact rule for an in-order vote is: refuse iff `source < max(signed sources)`.
4. D keeps `max(signed sources)`: in a window entry, or in `lowerBound.sourceEpoch` (raised to each pruned entry's source). History is surround-free, so pruned sources never exceed kept ones.

Example:

| Step | Event | Full history | D (entry kept or pruned) |
| --- | --- | --- | --- |
| 1 | Fork A, non-finality: sign `(100, 101)` … `(100, 300)` | — | — |
| 2 | Fork A justifies 150: sign `(150, 301)` | allow | allow |
| 3 | Deep reorg to fork B, justified 120: request `(120, 302)` | refuse, surrounds `(150, 301)` | refuse |
| 3' | Fork B justified ≥ 150: request `(s ≥ 150, 302)` | allow | allow |

Where D differs: target at or below `lowerBound.targetEpoch` (older than the 64 kept entries). Full history could sign it; D refuses. Such an attestation is past its inclusion window (ends with the following epoch), so it has no value.

Behaviour during non-finality:

| | Effect |
| --- | --- |
| D | Record stays ≤ 64 entries; 1 `get` + 1 `put` per signature; time bound unaffected (wall clock) |
| Prune at finalization (Nimbus) | Needs the finalized epoch → from the untrusted host. Record grows while finality is absent: ~1,575 entries / week / key ≈ 170 KiB rewritten per signature (estimate). |
| Span tables (Lodestar) | Span updates widen with the source–target gap |

Liveness hazard common to every model: after signing source 100, a fork justified at 98 cannot be attested until it justifies ≥ 100. With two validator clients on beacon nodes with different fork views, either can pin the source. To be handled in the HA validator (agree on attestation data before requesting a signature), not in the store.

Status: D with `ATTESTATION_WINDOW = 64` stands, pending team review. Raising the window is a one-constant change.

## Options

| | A: watermark | B: full history, transactional | C: watermark + history records | D: windowed history in one record |
| --- | --- | --- | --- | --- |
| Arbiter | Per-key record, CAS | All rows, DB transaction | Per-key record, CAS | Per-key record, CAS |
| R2 on S3 | Yes | No | Yes | Yes |
| Writes / signature | 1 | Several, transactional | 2 | 1 |
| Out-of-order older duty | Refused | Allowed | Refused | Allowed inside window |
| Identical re-sign, older epoch | Refused | Allowed | Refused | Allowed inside window |
| Record size | ~100 B | Unbounded rows | ~100 B + rows | ≤ ~7 KiB |
| Backend interface | `get` / conditional `put` | Range reads + transactions | `get` / conditional `put` | `get` / conditional `put` |
| Audit trail | No | Yes | Yes | Window only; full via history log (03c) |
| Precedent | Teku, Prysm minimal, Dirk, tee-signer | Lighthouse, Lodestar, Nimbus, Prysm | — | Lighthouse / Nimbus pruned state, stored as one document |

## Decision

**D**, with the store-time bound.

- Exact rules where they matter (recent epochs), lower bound below — the same hybrid every full-history client converges on (finding 3).
- One CAS per signature on every backend (R2, R3).
- Lagging second validator client asking for the same attestation gets the same signature, not a refusal. Relevant for an HA validator in front of the signer.
- Bounded record (R5). No span tables: a linear scan over ≤ 64 entries replaces them.

Rejected:

| Option | Reason |
| --- | --- |
| A | Refuses identical re-signs and out-of-order duties; no history |
| B | No S3; transactional backend interface; unbounded growth |
| C | Two writes per signature for the same safety as A |

Not adopted from tee-signer:

| Idea | Reason |
| --- | --- |
| Raise ahead | Needs a single writer per mark; breaks with N signers on one record |
| Single-writer log + clone detection | Opposite of active-active (D5) |

Open, worth revisiting:

| Idea | Value |
| --- | --- |
| Object lock on the history log (03c) | Tamper-evident audit; protection against a malicious store administrator |
| Restart floor | Covers signatures lost with a rolled-back store |

## History (2026-11-10)

| Step | Event |
| --- | --- |
| 1 | Draft 0 specified option A (Q2, recommended for S3 / DynamoDB compatibility). |
| 2 | Review: expectation was one record per signing request. Lodestar reviewed → options A, B, C; C recommended. |
| 3 | Review raised the far-future lockout. Analysis: latent slashing under every model → trusted time bound required. |
| 4 | Dirk, Lighthouse, tee-signer reviewed. Watermark confirmed as common; shared store confirmed as unprecedented; store-time bound confirmed by tee-signer's clock horizon. |
| 5 | Prysm, Teku, Nimbus reviewed. Finding 3 → option D proposed. |
| 6 | Decision: D. Recorded as D15, D16. Q2 closed. |
| 7 | Review: preference for pruning at finalization, concern about long reorgs in non-finality. Analysis: D is exact for all in-order votes (section above). Kept D; window size open for team review. |
| 8 | Compared with Lodestar today: D loses only unlimited history / complete export. Added an asynchronous EIP-3076 history log with optional expiry (D17, 03c). |

## Sources

| Project | Revision | Paths |
| --- | --- | --- |
| ChainSafe/lodestar | `unstable` @ `d2440f7e84` (2026-11-11) | `packages/validator/src/slashingProtection/` |
| sigp/lighthouse | local checkout @ `8ec2640e0` (2025-09-04, may be stale) | `validator_client/slashing_protection/src/slashing_database.rs` |
| status-im/nimbus-eth2 | `0abc0dd` (2026-10-23) | `beacon_chain/validators/slashing_protection*.nim` |
| OffchainLabs/prysm | `af828ad` (2026-11-10) | `validator/db/kv/`, `validator/db/filesystem/` |
| Consensys/teku | `b37b256` (2026-11-10) | `ethereum/signingrecord/`, `ethereum/spec/.../signatures/LocalSlashingProtector*.java` |
| attestantio/dirk | `9429ac8` (2026-08-27) | `rules/standard/signbeacon*.go`, `services/ruler/golang/runner.go` |
| lidofinance/tee-signer | `d0c543c` (2026-11-10, pre-release) | `slashing-log/docs/marklog.md`, `signer-core/README.md`, `trusted-time/README.md` |

Not verified: which Prysm mode is the default; how often Lighthouse runs pruning; whether the Nitro enclave clock is host-independent.
