# 00 — Design assumptions

Status: **design inputs and proposed performance targets; capacity is not yet validated**.
Recorded 2026-11-22. The working scale target is approximately 10,000 validators, with flexibility
to revise it after measurement. The latency targets below are engineering proposals, not measured
results, protocol deadlines, or a production SLA.

This document covers the signing service and its authoritative slashing store. The existing
[architecture](./01-architecture.md), [slashing rules](./03-slashing-store.md), and
[storage threat model](./03d-storage-considerations.md) still define the safety requirements.
AWS instance pricing, storage choices, and the deployment benchmark plan are in
[AWS implementation research](./aws-implementation.md).

## Deployment assumptions

| Input | Working assumption | Status |
| --- | --- | --- |
| Scale | About 10,000 active validator public keys per deployment; not a hard maximum | User design target |
| Workload | Ethereum mainnet BLS signing, with bursts around duty times | Sizing baseline; other networks and forks need their own profiles |
| Colocation | Signer and PostgreSQL share a host for the initial evaluation; beacon and execution nodes run elsewhere | Proposed benchmark topology |
| Availability | Avoid infrastructure that may reclaim running capacity as part of normal operation | User requirement; AWS Spot excluded |
| Host capacity | Benchmark a signer against the whole deployment's load before relying on it as a failover target | Validation requirement; no demonstrated 10,000-key per-host guarantee |
| Latency | Use the provisional budgets below until measurements and validator-client behavior justify changes | Proposed |
| Safety | Persist authorization before producing a new slashable signature; refuse when authoritative state is uncertain | Existing design invariant |

Count active signing keys, rather than inferring request volume directly from staked ETH. This sizing
exercise excludes beacon-chain processing, execution-node storage, and future post-quantum signing.
Multiple validator clients and signer replicas may increase requests without increasing unique keys.

## Ethereum workload model

The mainnet baseline is a 12-second slot and 32 slots per epoch, or 384 seconds per epoch. Each active
validator attests once per epoch. Its assigned slot varies; the duty population in an individual slot
is not guaranteed to equal the mean. See [Ethereum proof of stake](https://ethereum.org/developers/docs/consensus-mechanisms/pos/).

For `N = 10,000` active keys:

| Quantity | Calculation | Estimate |
| --- | --- | --- |
| Unique attestations per epoch | `N` | 10,000 |
| Mean unique attestations per slot | `N / 32` | 312.5 |
| Mean unique attestations per second | `N / 384` | 26.04 |

These are counts of duties, not disk IOPS or total signing requests. Requests cluster around block
arrival and scheduled duty times. A benchmark at a uniform 26 requests/second misses the principal
latency risk.

| Duty or request | Load contribution | Authoritative slashing-store work in the current design |
| --- | --- | --- |
| Attestation | Roughly 313 new requests in a typical slot at this scale; actual assignments vary | Read and conditional write for a new accepted attestation |
| Aggregation selection proof | Up to roughly another 313 requests associated with that slot's assigned validators; timing and caching depend on the client | No slashing-record write |
| Aggregate and proof | Additional requests for selected aggregators | No slashing-record write |
| Block proposal and randao | Depends on the deployment's share of the network's proposer duties | Block authorization writes; randao does not |
| Sync committee duties | Repeated slot-level work for the deployment's selected committee members | No slashing-record write for the current sync message methods |
| Duplicate requests, retries, and redundant clients | Extra reads, signatures, queueing, and possible compare-and-swap retries | Identical requests may avoid a new write; safety still depends on durable prior authorization |
| Audit, health, and attested-status queries | Background writes and competing reads | Separate from new slashable authorization, but contend for resources |

A representative slot can therefore contain around 625 attestation and selection-proof requests
if their arrival windows overlap, plus the other duties above. This is a load-test scenario, not an
assertion that every client sends both classes simultaneously. Test the actual client schedule too.
The [validator specification](https://ethereum.github.io/consensus-specs/specs/phase0/validator/)
defines attestation and aggregation behavior. The repository's
[8,000-key workload analysis](../performance-optimization.md#load-per-slot-for-8000-mainnet-keys)
provides the starting test mix; its small-devnet sync-committee traffic is not a mainnet sizing model.

Attestation production starts after the expected block is received or the configured attestation
due time is reached, whichever is earlier. The baseline due time is about one third of a slot,
approximately four seconds. Signing is one step before publication, so neither the whole slot nor
the whole first four seconds is available to the signer. Leave room for client work, transport,
aggregation, and gossip. Recheck timing and request types for the network and fork actually deployed.
[Attestation timing](https://ethereum.github.io/consensus-specs/specs/phase0/validator/#attesting)

## Initial latency and overload design points

Measure request latency at the validator-client side, from sending a request until receiving the
complete response. Include transport, API processing, queueing, database work, and cryptography.
Report successful requests by duty class alongside errors and timeouts; excluding failed requests
must not make an overloaded system appear fast. Measure cold connections separately from reused ones.

| Metric or scenario | Proposed target |
| --- | --- |
| Routine request latency under the representative duty mix | p99 below 250 ms |
| Routine tail latency | p99.9 below 500 ms |
| Completion of the normal per-slot burst, including overlapping duties | Below 500 ms from the first request's submission to the last response |
| Headroom exercise | Approximately 1,000 offered signing requests/second with a documented duty mix and bounded queues |
| Expected operating load | No storage timeouts, dropped accepted work, or progressively growing queues |
| Deliberate overload or unavailable authority | Bounded, observable refusal; never bypass slashing checks or durability to meet a latency target |

The 1,000-request/second point is a stress target, not a forecast of steady mainnet load or a claim
about available hardware. Test both short bursts and sustained load, with new writes as well as
duplicates. Also test a 10,000-request catch-up burst to find overload behavior; it is not the normal
per-slot demand and need not meet the routine latency targets.

Latency can be decomposed into transport and queueing, record reads, conditional-write execution,
durable commit, cryptography, and response handling. Synchronous replicas add their acknowledgment
path. Optimize the measured dominant component rather than treating all database time as disk time.

## Authoritative state and availability

The current slashable signing path waits for `checkAndSet` before calling BLS signing. A new accepted
record normally involves a read followed by a version-conditional write; conflicting writers cause
bounded retries. Signing history is buffered separately. See
[signer implementation](../../packages/signer/src/signer.ts),
[slashing protection](../../packages/signer/src/slashingProtection/slashingProtection.ts), and
[PostgreSQL backend](../../packages/signer/src/slashingStore/stores/postgres.ts).

For PostgreSQL evaluation, retain `fsync=on`, `synchronous_commit=on`, and the normal data-integrity
settings. Local synchronous commit waits for WAL durability; it does not imply a remote replica
exists. PostgreSQL explicitly warns against asynchronous commit when external actions rely on a
transaction being remembered. A signature is such an action.
[PostgreSQL asynchronous commit](https://www.postgresql.org/docs/current/wal-async-commit.html)

One colocated host is one failure domain. Persistent storage can preserve state while the service
is unavailable; it does not provide continuous signing. If the required failure envelope includes
host or availability-zone loss, evaluate surviving signer capacity, synchronous replication,
promotion rules, and exclusion of stale writers together. All signers for a key must use one logical
authority; independent local databases cannot each authorize that key safely.

Periodic backups and asynchronous replicas alone do not establish that every emitted signature's
authorization survives failover. Include remote acknowledgment in latency measurements when it is
part of the durability requirement. Do not silently weaken that requirement when a replica fails.
[PostgreSQL synchronous replication](https://www.postgresql.org/docs/current/warm-standby.html#SYNCHRONOUS-REPLICATION)

Storage performance does not resolve the existing administrator-trust and rollback questions.
In particular, the identical-request path needs the durability analysis recorded in
[03d — Storage considerations](./03d-storage-considerations.md#postgresql-identical-request-retry).
A locally visible row alone does not prove the required replicas acknowledged it.

## Evidence and remaining validation

The [2026-11-21 performance report](../performance-optimization.md#results-8000-keys) measured one
Apple M-series laptop with internal NVMe, macOS, Node 24.22.1, and 8,000 keys. A 250-attestation burst
against existing records took about 0.85 s with the file store and 0.08 s with the memory store.
Pure-signing tests reached roughly 3,400 requests/second. These observations identify storage and
queueing as worthwhile investigation points in that setup; they do not establish PostgreSQL, EC2,
Linux, or enclave performance. The memory store has no durability.

As of this research, application wiring for networked stores and real PostgreSQL/Nitro performance
validation remain open in [TODO.md](../../TODO.md) and [09-implementation.md](./09-implementation.md).
Validate the full deployment path before declaring capacity, including key loading, restart time,
TLS, native bindings, clock checks, and safe recovery of authoritative state.

The outstanding design decisions are the accepted failure envelope, failover-time target, final
latency budget, retained history size, number of redundant clients, and capacity required on each
surviving host. Hardware and storage comparisons must use the same workload and durability settings.
