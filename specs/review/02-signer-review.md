# 02 — Signer review

2026-11-12 · reviewed `c42628e` · scope: `SignerCore` and its immediate contracts.

**The library design is suitable to build tonight. Resolve the three items below while
implementing it. No signing-safety blocker was found under the stated input and store
assumptions; this is a design review, not implementation verification.**

Accepted boundaries:

- The API performs fieldwise JSON validation; direct callers supply valid typed values.
  Duplicate runtime validation inside `SignerCore` is not required.
- Interchange handling belongs to `SlashingInterchange` and the application.
- Authorization, secret loading, store connections, and duty validation remain outside
  the core. This matches D20/D21.
- Slashing state satisfies A5/A6 and preserves prior signing constraints for each
  enabled key. Applications finish any required import before enabling signing.

## Tonight

### ~~S1 — Concurrent calls can trigger false rollback detection~~

**Addressed (2026-11-12):** per-record in-process lock added to [03, Algorithm](../specs/remote-signer/03-slashing-store.md#algorithm), matching Lodestar's promise chain. Backend CAS kept.

~~References: [02, Lifecycle](../specs/remote-signer/02-signer.md#lifecycle),
[03, Algorithm](../specs/remote-signer/03-slashing-store.md#algorithm).~~

~~The core permits concurrent signing calls; 03 no longer specifies a local mutex.
Its floor algorithm assumes responses arrive in state order:~~

1. ~~A reads state with maximum slot `100`; its response is delayed.~~
2. ~~B commits slot `101` and advances the local floor to `101`.~~
3. ~~A receives its valid earlier snapshot and throws `STORE_UNAVAILABLE` as a rollback.~~

~~A delayed successful write response can also assign `101` after another call set `102`,
decreasing the purported highest-observed floor. CAS still prevents conflicting writes;
the defect affects availability and local rollback detection.~~

~~**Fix:** serialize local operations per store record, or make floor checks account for
overlapping reads. For the latter, compare against the floor captured before the read
and advance the shared floor with `max`, including after writes. Keep backend CAS.~~

### ~~S2 — History requires a result that slashing protection does not return~~

**Addressed (2026-11-12):** `checkAndSet*` return `{wrote: boolean}` (03); the Slashable flow logs history only when `wrote`, and a history failure never fails the request (02).

~~References: [02, Slashable flow](../specs/remote-signer/02-signer.md#flow-slashable),
[03, SlashingProtection](../specs/remote-signer/03-slashing-store.md#algorithm).~~

~~Step 7 logs only newly written entries, but both `checkAndSet*` methods return
`Promise<void>`. The caller cannot distinguish a new reservation from an identical retry.~~

~~**Fix:** return an explicit result, e.g. `Promise<{wrote: boolean}>`. Return `true`
only after successful CAS and `false` for an identical existing reservation. History
buffering must not turn a successful signature into a request failure.~~

### ~~S3 — “Future only” admits the current slot for two seconds~~

**Addressed (2026-11-12):** the guard is now strict `slot <= currentSlot` with no tolerance, as in Lodestar (02, Shared definitions).

~~Reference: [02, Slot guards](../specs/remote-signer/02-signer.md#shared-definitions).~~

~~At `now = startTime(slot) + 1000`, the refusal test
`startTime(slot) <= now - 2000` is false. Proposer preferences for the current slot
are therefore accepted. The pinned
[Lodestar implementation](https://github.com/ChainSafe/lodestar/blob/b74e8e576d/packages/validator/src/services/validatorStore.ts#L927)
rejects `proposalSlot <= currentSlot`.~~

~~**Resolve:** use `proposalSlot > currentSlot` for strict future-only behavior. If the
two-second grace is intentional, retain it but document that exception instead of
claiming exact Lodestar behavior. Test the slot boundary explicitly.~~

## Core contract clarifications

| Contract | Specify before implementing |
| --- | --- |
| Input validity | Number-backed unsigned fields are finite, nonnegative safe integers; byte lengths and bigint ranges match SSZ. API validation establishes this before conversion/signing; direct callers preserve it. Numeric JSON `100.9` passes the tested `fromJson` and hashes as slot `100`, so conversion alone does not establish the precondition. |
| Current fork | Define “current/previous” in D13 using the configured schedule and trusted current time, not the newest compiled fork or the request's fork. Specify freshness/failure behavior when this check needs time outside the Guarded flow. Update the active fork across activation boundaries. |
| Shutdown | Stop scheduling background work before draining it. `close()` must cover existing history flush/prune jobs as well as sign calls; after it resolves, the application may close the stores. Make repeated `close()` calls safe. |

The input rule above is structural validation. It does not move deferred attestation
validity checks or duty checks into the core.

## Alignment confirmed

Compared the typed methods with Lodestar `validatorStore.ts` and
`externalSignerClient.ts` at `b74e8e576d`:

- Public keys are derived from secrets; slashing records use that derived identity.
- Signing roots and domains are computed locally; caller roots are equality claims.
- Attestations select the target epoch; sync messages sign the block root; aggregates
  select the SSZ type by fork; fixed-domain methods use their specified fork versions.
- Eligible post-Deneb exits use the Capella domain. The previous audit's blanket
  rejection of Capella `fork_info` is addressed. D13 still limits accepted message epochs.
- Slashable authorization precedes signing; key removal preserves protection records.

## Tomorrow — outside the core build

These remain application/dependency work, not reasons to put interchange or deployment
logic back into `SignerCore`.

| Area | Follow-up |
| --- | --- |
| [03, Interchange](../specs/remote-signer/03-slashing-store.md#eip-3076) | Import still needs minimum floors and a conflict-safe merge. CAS does not make migration safe while old signers remain active. Require quiescence and completed import before activation. See prior audit R2/R3/R5 and [EIP-3076](https://eips.ethereum.org/EIPS/eip-3076#conditions). |
| [03c, Export](../specs/remote-signer/03c-signing-history.md#reading-and-export) | Merging incomplete audit history with compact protection state can reopen gaps at the destination. Separate safe migration export from best-effort audit export; prior audit R4. |
| [03d, Durability](../specs/remote-signer/03d-storage-considerations.md#postgresql-identical-request-retry) | Select a production backend whose successful authorization reads/writes survive the declared failover model, including identical retries. This does not block a memory-backed core build. |
| [04, Bundles](../specs/remote-signer/04-secrets.md#payload-plaintext-json) | Bind key bundles to their authorized store/configuration before deployment; prior audit R1 remains an application concern. |
| [README, Attestation TODO](../specs/remote-signer/README.md#todos) | “Index is 0 after Electra” needs a Gloas exception: the pinned Lodestar code allows `0` or `1` for payload status. Keep these checks deferred as intended. |
| Application documents | 01's diagram still shows the core contacting KMS/secret sources; label the application boundary. 06's `/upcheck` needs the client's JSON response contract. Reconcile 05's 120-second boot deadline with keystore loading, and 07's failover claim with actual health-check/request timeouts. |

Prior findings: [remote-signer audit](../specs/review/00-remote-signer-audit.md).

## Focused acceptance checks

- Same-key concurrent identical/conflicting requests, delayed reads, and reordered CAS acknowledgments.
- New reservation versus identical retry: correct history result; history failure does not fail signing.
- Signing-root/domain vectors for every method, including fork transitions and Capella-domain exits.
- Guard boundaries at slot start and ±2 seconds; expired time sample and refresh failure.
- Duplicate key addition, removal during signing, and close during active history work.
- API integration: reject fractional/negative/unsafe numeric fields before calling the core.

Validation performed: dependency-source comparison, executable SSZ coercion and guard
boundary checks, and a minimal concurrency trace. No signer implementation was tested.
