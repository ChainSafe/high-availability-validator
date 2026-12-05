# Security findings

Audit evidence recorded on 2026-12-05. Follow-up work is tracked in root
[TODO.md](../TODO.md), item 37.

The review covered main at `4e1a47f` and the boot-floor implementation in the
`feat/boot-slashing-floor` working tree based on that commit. The reproductions
below used the latter: the boot floor was enabled. At the time of review those
implementation changes were uncommitted and were not on main.

| ID | Finding | Evidence | Required condition |
| --- | --- | --- | --- |
| SF-01 | A running signer can sign a conflicting duty after another signer's unseen reservation is removed | Reproduced with two verified conflicting block signatures | Authoritative backing state is restored while signers remain running |
| SF-02 | Equal-maximum rollback can remove a reservation without tripping the local floor | Reproduced with two verified conflicting block signatures | An older record replaces current state while the signer remains running |
| SF-03 | An identical retry may sign against a PostgreSQL reservation that can still be lost on failover | Source-supported concern; not reproduced against a live PostgreSQL cluster | A visible local commit lacks replication durability, then failover loses it |

## Scope and evidence

SF-01 and SF-02 require actual alteration of authoritative storage. They do not
establish that a network attacker, API client, or ordinary operator has that
authority. Whether a particular deployment's host administrator can restore the
store is a separate prerequisite to verify. The existing architecture trusts
store integrity and excludes malicious store administrators; these findings
concern the stronger rollback threat model motivating the boot floor.
See [architecture](remote-signer/01-architecture.md#threat-model) and
[storage considerations](remote-signer/03d-storage-considerations.md).

The local diagnostic called the actual `Signer.signBlock` implementation with a
delegating wrapper around `MemorySlashingStore`. It simulated administrator
restoration of backing state, while each store operation retained its real CAS
semantics. Signers booted at slot 100 with a fixed clock interval, 12-second slots
and the two-second future tolerance, producing `bootSlot = 100`. Each signer had
its own in-memory floor map. The conflicting headers used the same slot and
proposer index, with different parent roots. Both returned BLS signatures were
independently verified against their signing roots.

These pairs meet the message-level double-proposal conditions; a chain must
also consider the validator slashable. No beacon-state slashing transition was
executed. The primary conditions are in the consensus specification's
[proposer slashing processing](https://ethereum.github.io/consensus-specs/specs/phase0/beacon-chain/#proposer-slashings).

The temporary diagnostic ran with `pnpm exec tsx` and was removed after the
review. The sequences below preserve its inputs and observed outcomes; a
checked-in reproduction and real-backend validation remain audit work under
root TODO item 37. This evidence is a signer-level reproduction, not a production
database exploitation test.

## SF-01: Unobserved peer reservation lost during a live rollback

Two signers A and B share the same key and store. Both boot at slot 100. B has
not yet read that key's block record. A metadata-only snapshot from before any
block reservation is available.

| Step | Action | Result |
| --- | --- | --- |
| 1 | At slot 101, A requests header X for slot 101 | Reads no block record; create-only CAS succeeds; returns signature X |
| 2 | Restore the metadata-only snapshot without restarting either signer | The block reservation disappears; network metadata still matches |
| 3 | B requests a different header Y for slot 101 | Reads no block record; create-only CAS succeeds; returns signature Y |

The diagnostic modeled step 2 by replacing the active memory store with a fresh
instance initialized with the same network metadata. Both signatures verified.

The first database entry would prevent the second signature **if it remained
present**. After restoration, B has neither that entry nor a remembered per-key
maximum. Its immutable boot floor excludes slots through 100, so slot 101 passes.
The second write succeeds against the genuinely absent current record. It does
not reuse a stale expected version or require a fabricated CAS response.

**Impact:** the boot floor does not protect a still-running signer against loss
of reservations created by a peer after its boot. Restarting B after the first
signature would capture a new floor covering slot 101; this sequence deliberately
keeps B running.

Source: [`SlashingProtection.checkAndSet`](../packages/signer/src/slashingProtection/slashingProtection.ts)
and [`MemorySlashingStore`](../packages/signer/src/slashingStore/stores/memory.ts).

## SF-02: Equal-maximum rollback with an out-of-order reservation

One signer boots at slot 100. At slot 102 it processes the sequence below.
Records remain within the history window, so `lowerBound` stays `null`.
Version labels are those observed in the diagnostic.

| Step | Action | Stored block slots | Stored version | Remembered maximum |
| --- | --- | --- | --- | --- |
| 1 | Sign slot 102; retain a snapshot of its record | 102 | v2 | 102 |
| 2 | Sign header X for slot 101 | 101, 102 | v3 | 102 |
| 3 | Administrator replaces the record with the step-1 value, using a real conditional write against v3 | 102 | v4 | 102 |
| 4 | Request different header Y for slot 101; signer reads v4 and writes against v4 | 101, 102 | v5 | 102 |

Both slot-101 signatures verified. Step 3 deliberately produced a **new version**:
the result does not depend on reusing an old version token.

The local rollback check compares the record's maximum slot with the remembered
maximum. Both are 102 after restoration. It does not compare the requested slot
with that maximum. The windowed rules permit out-of-order slot 101, its old entry
has disappeared, no lower bound excludes it, and `101 > bootSlot`. The future-time
bound also permits a past slot. The signer consequently writes the conflicting
reservation against the current version and signs.

**Impact:** even a signer that personally authorized the lost reservation can
miss a rollback that preserves the maximum. Keeping CAS version tokens fresh
does not address this check. A new boot floor captured at slot 102 rejects this
historical duty, but the existing process retains its slot-100 boot floor.

Sources: [`checkAndSet`](../packages/signer/src/slashingProtection/slashingProtection.ts),
[`checkBlockRules`](../packages/signer/src/slashingProtection/rules.ts),
[`updateBlockRecord`](../packages/signer/src/slashingProtection/records.ts), and the
[equal-maximum example in 03d](remote-signer/03d-storage-considerations.md#in-memory-rollback-floor).

## SF-03: PostgreSQL identical retry before replication durability

**Unverified on a live cluster.** Patroni documents that cancellation of a
PostgreSQL backend while waiting for synchronous replication acknowledgment can
leave changes visible to other backends even though they have not replicated and
may be lost on standby promotion. The caveat also applies with strict synchronous
mode. See [Patroni replication modes](https://patroni.readthedocs.io/en/latest/replication_modes.html#synchronous-mode).

The suspected application sequence is:

| Step | Event |
| --- | --- |
| 1 | A's reservation commits locally, but replication acknowledgment is interrupted; A does not receive a successful write response and does not sign |
| 2 | B reads that reservation and receives `allowNoWrite` for an identical request; B returns a signature without a new durability barrier |
| 3 | Failover promotes a replica without the reservation |
| 4 | A still-running signer with insufficient local history accepts a conflicting request above its boot floor |

The concern is specifically whether a successful read authorizes a signature
before the reservation satisfies the deployment's durability guarantee. An
identical signature is itself harmless; losing its reservation creates the
subsequent risk. The boot floor does not advance when the database fails over.

The repository's [Patroni template](../infrastructure/aws/ansible/roles/postgres/templates/patroni.yml.j2)
uses quorum synchronous mode, strict mode, one synchronous replica, and
`synchronous_commit: on` outside its single-host test configuration. This concern
is therefore not a claim that the intended deployment simply uses asynchronous
replication. Its exact cancellation, visibility and promotion sequence needs
validation against that configuration before treating it as a confirmed backend
defect.

Sources: [`allowNoWrite` return path](../packages/signer/src/slashingProtection/slashingProtection.ts),
[`PostgresSlashingStore`](../packages/signer/src/slashingStore/stores/postgres.ts), and
[03d's identical-retry discussion](remote-signer/03d-storage-considerations.md#postgresql-identical-request-retry).
