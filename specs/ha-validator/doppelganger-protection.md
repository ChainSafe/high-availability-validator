# Doppelganger Protection

Status: **draft** — from design discussion on 2026-11-10. Sections marked _proposed_ go beyond the PRD.

Related: [ha-validator-prd.md](./ha-validator-prd.md) (R-SAFE-1, R-KEY-2), [lodestar-ha-baseline.md](./lodestar-ha-baseline.md) (L10), [remote-signer/03-slashing-store.md](../remote-signer/03-slashing-store.md), [remote-signer/06-host.md](../remote-signer/06-host.md).

## Purpose

| Threat | Handled by |
| --- | --- |
| Duplicate instance **inside** the cluster (sibling, third member) | Shared record: one message per key per slot / target. Not doppelganger protection. |
| Copy of the key **outside** the cluster (foreign signer) | Doppelganger protection (this document) |

A sibling is never a doppelganger.

## Terms

| Term | Meaning |
| --- | --- |
| Shared record | The strictly consistent record of what the cluster signed. PRD: safety ledger. Remote signer: slashing store. |
| Liveness | Beacon API `POST /eth/v1/validator/liveness/{epoch}`: was this validator index seen in the epoch |
| Foreign signer | Holder of the same key that does not sign through the shared record |

## Prior art

| Client | Behaviour |
| --- | --- |
| Lodestar | Opt-in. Polls one node at 75% of the last slot of each epoch. Key registered in epoch N is safe at end of N+2. Skips detection if the **local** slashing DB has an attestation for `currentEpoch - 1` (restart shortcut; the only use of `hasAttestedInEpoch`). On detection: SIGINT. |
| Vero | Opt-in. Queries every node: current epoch at once, N+1 at start of N+2, again mid last slot of N+2 (EIP-7045 inclusion window). Any live index aborts startup. |

## Requirements (PRD)

| ID | Requirement |
| --- | --- |
| R-SAFE-1 | Detection uses every node; on by default for keys the shared record has not seen recently; skipped for keys with recent activity |
| R-KEY-2 | Import with fresh state triggers detection; a PQ key with fresh state is refused |

## Rule

Liveness alone cannot tell a sibling from a foreign signer. The shared record can.

> Key K is a doppelganger in epoch E iff the chain shows K live in E **and** the shared record has no attestation for K with target E.

## Procedure _(proposed)_

Per key, at registration in epoch N (start, import, keymanager add):

| Step | Action | Outcome |
| --- | --- | --- |
| 1 | Ask the shared record: attested in N-1 or N? | `yes` → **VerifiedSafe**, sign immediately |
| 2 | Otherwise **Unverified**: sign nothing for K | |
| 3 | Poll liveness on every node for N and N+1 (Vero schedule, including the EIP-7045 recheck) | |
| 4 | Any node reports K live in E, shared record says `no` / `unknown` for E | **DoppelgangerDetected**: K never signs; alert |
| 5 | K live in E, shared record says `yes` for E | Cluster activity (a sibling verified first). Continue. |
| 6 | N+1 complete, nothing detected | **VerifiedSafe** |

- Step 1 is cluster-wide: any member's signature counts, because everything in the shared record passed its gate.
- `unknown` (epoch below the record's window) is treated as `no`.
- Sync committee duties follow the same status (baseline L16 does not filter them).

## Querying the shared record

| Deployment | Source |
| --- | --- |
| Embedded record (A1), embedded signer core | `SlashingProtection.hasAttestedInEpoch` directly |
| Remote signer | `POST /chainsafe/v1/attested` — non-standard, batched, read-only (remote-signer D18) |

A local "did I attest last epoch" marker is not enough: it answers for one instance, the rule needs the cluster.

## Limits

| Case | Detected? |
| --- | --- |
| Foreign signer active, cluster has not signed K yet (fresh or dormant key) | Yes. The case that prevents slashing. |
| Foreign signer starts while the cluster signs K, both see the same head | No. Identical attestations look like one validator. |
| Same, but they sign different data | Too late. A double vote exists once both sign. |
| Forged answer from a compromised signer host | Weakens detection (false `yes` skips the wait). Cannot cause a signature. |

Consequences:

- Continuous detection after startup adds little. Not specified.
- Protection against foreign copies = startup detection + key custody. With the TEE signer the key cannot be copied out of the enclave.

## Stock validator clients

A non-cluster VC pointed at the remote signer does not know the `attested` endpoint. It uses its own startup detection, which flags a running sibling as a doppelganger. Same as today; ledger-aware detection is available only to the HA validator.

## Open questions

| # | Question |
| --- | --- |
| 1 | Are the PRD safety ledger and the remote signer's slashing store one component or two (see R-SIG-9)? Decides where the query lives. |
| 2 | On detection: disable the key (proposed above) or stop the process (Lodestar, Vero)? |
| 3 | "Recent" in R-SAFE-1: proposed N-1 or N. Wider window? |
| 4 | Keys added at runtime (keymanager): Vero skips the check until restart; proposed here: always check. |
