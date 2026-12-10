# 03d — Storage Considerations

Status: **research; no backend selected**. Sources reviewed 2026-11-11.

Extends [03](./03-slashing-store.md), [03b](./03b-slashing-store-research.md), and
[03c](./03c-signing-history.md). The boot-floor closure below is implemented; the broader storage threat model remains research.

## Scope and trust boundary

- Goal: no slashable signature despite compromised storage hosts or administrators.
- Signer code, validator keys, and application database credentials remain inside TEEs.
- Storage remains outside TEEs: self-hosted databases, managed databases, or cloud storage APIs.
- Threats include stolen administrator credentials, malicious employees, and compromise of multiple hosts.
- Assume correct signer code, sound TEE hardware/attestation, and an honest cloud provider implementation.
  Customer cloud-account administrators are untrusted. Provider compromise is a separate threat tier.
- The authoritative record uses compare-and-swap (CAS) for slashing protection. Historical records support audit.
- Recovery after lost safety state remains open. It must never authorize a conflicting signature.

The [A5 assumption](./README.md#security-assumptions) still requires trustworthy authorization for duties
after each signer boots. The boot floor removes dependence on stored pre-boot history for signing safety;
it does not prove global freshness. A6 is the injected clock trust boundary ([08](./08-clock.md)), not database time.

## Required properties

| Property | Requirement |
| --- | --- |
| Atomicity | Conflicting requests cannot both acquire authorization, across all signers and regions. |
| Durability | Authorization survives the declared failure set before signing, including identical re-signs. |
| Authenticity | The signer detects unauthorized record modification and substitution. |
| Freshness | Authentic old state cannot be accepted as current state. |
| Consistent history | Storage cannot present conflicting accepted histories to different signers. |
| Safe restart | New signers establish authoritative state before serving requests. Missing state does not imply an unused key. |
| Availability | Signing continues within a specified host, region, network, and administrator failure envelope. |

Encryption at rest does not prevent deletion or rollback. TEE-side authenticated encryption can detect
record modification, but old ciphertext remains valid. Bind authenticated records to the validator,
network, duty type, and protocol version.

Signatures, authenticated hash chains, and sequence numbers do not prove freshness when their latest
trusted reference can be rolled back with the data. Two legitimate enclaves can also produce authentic
conflicting successors if a malicious store falsely authorizes both.

## How HA affects signing

An HA service replicates state and controls which replicas may accept writes. Some products expose one
endpoint; others require client routing between regional endpoints. Failover can introduce a signing pause.

| Replication | Acknowledgment | Signing risk |
| --- | --- | --- |
| Asynchronous | Before required remote copies are durable | A signature can escape before its authorization reaches the failover replica. |
| Synchronous | After required copies are durable | Safe only with correct commit acknowledgment, replica selection, and exclusion of stale writers. |

Example: a correctly implemented three-voter consensus store under crash-failure assumptions. Writes
require two votes. Two communicating nodes can continue after one fails; an isolated node cannot write.
If all three are isolated, writes stop. Majority overlap prevents independent conflicting commits. [Raft]

If isolated regions independently authorize different blocks for the same slot, later database conflict
resolution cannot retract the signatures. Availability therefore requires connectivity to sufficient
authority. Ordinary replication does not tolerate arbitrary malicious behavior. [Raft]

Multi-AZ placement covers different failures than multi-region placement. Neither establishes independent
administration. One account or deployment credential may control every replica.

### Regional vs. Availability Zone failure modes

Availability Zones within an AWS region provide physical isolation (independent facilities, flood plains,
power substations, and fiber entrances 10–60 miles apart), tolerating localized hardware or facility losses.
However, AZs share regional control planes, internal DNS, authentication fabrics (IAM/STS), and foundational
services (such as DynamoDB, S3, or Kinesis).

Historically, major cloud disruptions are rarely confined to a single physical AZ; cascading logical,
control-plane, or routing failures routinely cause whole-region degradation across all AZs simultaneously
(for example, US-East-1 disruptions in 2011, 2017, 2020, and 2021). Severe regional incidents occur roughly
once every 1–3 years (more frequently in high-density regions like US-East-1 than mature secondary regions
like US-West-2 or EU-Central-1).

Implications for signing safety:

- **Multi-AZ blast radius**: Multi-AZ protects against physical host or data-center outages, but collapses
  under a regional control-plane or internal network partition.
- **Cross-region failover hazards**: Asynchronous cross-region replication risks conflicting authorization
  (split-brain double-signing) during a partition. Synchronous cross-region consensus introduces prohibitive
  WAN latency (50–100 ms) and stops progress if cross-region links degrade.
- **Safety over liveness**: A whole-region outage must result in an immediate, fail-closed signing pause.
  Inactivity leak penalties are negligible compared to double-signing slashing. Cross-region failover must
  never occur without provable, single-authority lease handover.

## Threat model

| Attack | Failure | Required protection or boundary |
| --- | --- | --- |
| Delete one host's data files | Local state loss | Durable surviving replicas; safe replacement and rejoin. |
| Delete or overwrite records through admin APIs | Destructive changes replicate | Enforcement outside the attacker's administrative control. |
| Restore an old snapshot or replay a valid record | Authentic but stale state | Independent evidence of authoritative state. |
| Fabricate reads or successful CAS responses | Conflicting signatures despite apparently successful writes | Trusted service implementation or verifiable authorization beyond that server. |
| Present different histories to different signers | Each signer accepts a different branch | Prevent conflicting authorization before signing; later detection is insufficient. |
| Promote a stale replica, disable replication, or create another cluster | Lost commits or multiple authorities | Protected topology, membership, and failover rules; reject obsolete authorities. |
| Delete backups or disable encryption keys | State becomes unrecoverable or unreadable | Independent recovery material and key administration. |
| Revoke access, isolate networks, or stop all hosts | Signing outage | Independent surviving infrastructure; otherwise stop safely. |
| Forge database time | Future-duty checks become unsafe | Time source outside the compromised database's control. |
| Change key-release policy or approved signer image | Bypass the intended TEE boundary | Separate, protected authority over release policy and code approval. |
| Compromise hosts sequentially | Accumulate credentials or erase surviving state | Explicit compromise window, credential rotation, and safe membership replacement. |

Root on a self-hosted database can alter the server and bypass client authentication. Keeping the client's
credentials inside a TEE does not prevent this. A customer administrator of a managed service acts through
provider APIs, but may still grant another identity destructive permissions.

If the attacker controls every storage copy and all remembered freshness evidence, safe continued signing
after restart cannot be established from those copies alone. Refusal preserves safety. It does not preserve
availability. A host operator can also stop the signer outright. [Nimble]

## Storage candidates

These are storage primitives, not complete administrator-resistant signing architectures.

| Candidate | Useful guarantees | Remaining work |
| --- | --- | --- |
| PostgreSQL with synchronous replication | Transactions, conditional updates, durable standby acknowledgments | Safe failover, stale-writer exclusion, durable retry handling, and protection from host/admin tampering. [PostgreSQL] [Patroni] |
| Managed distributed SQL, e.g. Spanner | Strong transaction ordering across distributed infrastructure | Authorized destructive operations remain possible; protect the signing authority separately. [Spanner] |
| DynamoDB regional table | Conditional writes; regional HA | Regional disaster recovery and hostile administration require additional design. [DynamoDB-design] |
| DynamoDB global table, multi-Region strong consistency (MRSC) | Synchronous cross-region replication; conditions evaluate against the latest item | Protect state and configuration from administrators; evaluate regional latency and failover. [DynamoDB] |
| DynamoDB global table, multi-Region eventual consistency (MREC) | Asynchronous regional replication; local conditions; later conflict resolution | Unsuitable for independent regional writers using the current slashing CAS protocol. [DynamoDB] |
| S3 conditional writes + compliance Object Lock | Conditional object updates; retention of protected versions | Establish authoritative history, concurrent authorization, and safe recovery; current `get`/`put` alone is insufficient. [S3-CAS] [S3-lock] |

MRSC is distinct from DynamoDB's default MREC mode. The blanket exclusion of multi-writer global tables
in [03](./03-slashing-store.md) needs review against MRSC's guarantees. [DynamoDB]

### S3 retention limits

- Compliance mode protects a retained object version from deletion, including by the account root user.
- New versions and delete markers remain possible. A protected old version need not be the current version.
- `If-None-Match: *` checks the current version. A current delete marker can permit creation again.
- Governance mode can be bypassed with sufficient permissions; it is weaker against administrators.
- Retention expires. Validate protection for each safety-relevant version; bucket defaults alone are insufficient.
- AWS documents account deletion as an exception to compliance retention.
- Cross-region replication is asynchronous. Object Lock does not protect encryption keys from deletion.

Preservation of historical bytes does not establish which state may authorize the next signature.
An immutable authorization log needs a concurrency and recovery protocol. [S3-lock] [S3-CAS] [S3-considerations]

## Architecture options

| Option | Authority | Principal constraint |
| --- | --- | --- |
| Managed service with protected administration | Provider-enforced operations and policies the modeled attacker cannot override | Enumerate every destructive API and policy-changing role. Ordinary IAM restrictions under the same compromised administrator are insufficient. |
| TEE authorization service over external storage | Small trusted state machines endorse accepted state transitions or log heads | Verify fresh authorization and current membership; specify restart, reconfiguration, and recovery. Database stays outside TEEs. [Nimble] |
| Byzantine-fault-tolerant authority | Independent participants agree despite a bounded malicious subset | A conventional PBFT design uses at least `3f + 1` replicas for `f` Byzantine faults; progress also requires suitable communication. Four hosts under one compromised administrator do not establish `f = 1`. [PBFT] |

An independent witness must participate in the authorization protocol; an asynchronous audit copy is
insufficient. A digest can detect missing data but cannot reconstruct it. Availability requires surviving
payloads as well as trustworthy authorization state.

These options do not inherently require threshold BLS signing. They may change D3/D5: the store as sole
arbiter and stateless signers. Nimble is relevant research, not a selected production dependency.

## Gaps in the current specification

### In-memory rollback floor

[03](./03-slashing-store.md#boot-floor-both-duties) now combines an immutable time-derived boot floor
with the existing highest-observed slot/target map. No stored record, including an identical re-sign,
can bypass the boot floor. This closes the **restart/pre-boot-history gap**, conditional on correct prior
time bounds and the clock assumptions in [08](./08-clock.md). Follow-up: [TODO 47](../../TODO.md).

| Case | Status |
| --- | --- |
| Restart after rollback, deletion, or equal-maximum replay | Closed for pre-boot authorizations: block `> bootSlot`, target `> bootEpoch`, source `>= bootEpoch`; unavailable boot time prevents initialization. |
| Live rollback removes a peer's post-boot reservation before this signer reads it | Still open: the boot floor does not cover the duty, and no local observation detects its deletion. |
| Lower maximum after a live signer's read/write | Existing per-key map detects regression and refuses. |
| Equal-maximum replay while the signer stays up | Still open for post-boot duties; maxima do not commit to the entries or lower bound. |
| Cold-start liveness | No bypass: source must reach boot epoch. About two epochs under progressing justification, unbounded under non-finality; a fleet-wide restart can itself prevent that progress. |

The two live rollback cases require restoration of authoritative backing state while signers remain
running. They do not require false CAS success; both were reproduced with real conditional writes.
Evidence and threat-model prerequisites: [security findings SF-01 and SF-02](../security-findings.md).

The window permits out-of-order requests:

```text
A: authorize slot 102             maximum = 102
B: then authorize slot 101        maximum = 102
Replay A: slot 101 disappears     maximum = 102
```

After a restart whose boot floor covers 102, a conflicting 101 is refused. During the same process
lifetime, if both slots are above its boot floor, the maximum check still accepts this replay and a
conflicting 101 can pass. Authentic record replay suffices; no forgery is needed.

Remembering a state digest and sequence would improve local detection, but would not establish global
freshness. A network-matching `meta` record also survives whole-store rollback. An entirely empty store
still needs valid network metadata; recreating it cannot remove the time-derived floor.

### Asynchronous signing history

[03c](./03c-signing-history.md) returns signatures before audit persistence. A crash can leave a signature
without an audit entry. Rolling back authoritative state then removes the remaining stored safety evidence. The boot floor fences pre-boot duties after restart,
but does not repair missing audit history or protect all post-boot authorizations.

- The claimed one-flush-interval loss bound applies only while flushes succeed.
- Repeated failures accumulate a larger backlog; buffer overflow explicitly drops entries.
- The same store/admin boundary does not provide independent protection.
- Best-effort audit is acceptable only if safety never depends on its completeness.
- Any log used for rollback defense must durably record the required authorization before signing.

### PostgreSQL identical-request retry

PostgreSQL can expose a locally committed transaction while synchronous replication acknowledgment is
pending. If that wait is cancelled, visible changes can still be lost during failover. [Patroni]

The current `allow, no write` path could let a second signer read such a reservation and sign before it is
durable on the required replicas. This is a potential application-level consequence, not a reproduced
failure of the deployed PostgreSQL configuration. The boot floor refuses old identical requests but
does not add a durability barrier for requests above the floor. Audit the cancellation, visibility and
promotion sequence against the intended configuration: [security finding SF-03](../security-findings.md).

### Time and key release

Database time is not trusted when the database host is compromised. TLS authenticates the endpoint, not
the truth of its clock.

An administrator able to edit KMS policy may remove enclave-only release conditions or authorize different
code. Protect this authority separately from storage administration. [KMS-policy]

## Decisions required

1. Define compromised roles and their powers: host root, DBA, account admin, organization admin, key-policy admin.
2. Define tolerated simultaneous and sequential compromises; identify independent administrative domains.
3. Select the authority that prevents rollback and conflicting authorization.
4. Define the availability envelope: region loss, partition behavior, signing latency, and failover time.
5. Specify bootstrap, membership changes, stale-instance rejection, and recovery after missing state.
6. Define audit completeness and retention separately from signing safety.

Backend acceptance must exercise concurrent conflicting requests, acknowledged-write loss, false CAS
success, snapshot replay, equal-maximum rollback, enclave restart, stale failover, privilege changes,
and audit failure. The boot-floor tests cover the pre-boot replay/restart subset only. Expected result: one consistent authorization history or refusal to sign.

**Acceptance invariant:** before signing, authorization must be committed so that no other authorized
signer, including a newly started signer, can accept a conflicting history under the declared threat model.

[Raft]: https://raft.github.io/raft.pdf "Raft: In Search of an Understandable Consensus Algorithm"
[PostgreSQL]: https://www.postgresql.org/docs/current/warm-standby.html "PostgreSQL standby servers and synchronous replication"
[Patroni]: https://patroni.readthedocs.io/en/latest/replication_modes.html "Patroni replication modes and durability caveats"
[Spanner]: https://docs.cloud.google.com/spanner/docs/true-time-external-consistency "Spanner external consistency"
[DynamoDB]: https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/V2globaltables_HowItWorks.html "DynamoDB global-table consistency modes"
[DynamoDB-design]: https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-global-table-design.html "DynamoDB regional and global-table design"
[S3-CAS]: https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html "S3 conditional-write semantics"
[S3-lock]: https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html "S3 Object Lock modes and retention"
[S3-considerations]: https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock-managing.html "S3 Object Lock replication, encryption, and delete markers"
[Nimble]: https://www.usenix.org/system/files/osdi23-angel.pdf "Nimble: Rollback Protection for Confidential Cloud Services"
[PBFT]: https://pdos.csail.mit.edu/6.824/papers/castro-practicalbft.pdf "Practical Byzantine Fault Tolerance"
[KMS-policy]: https://docs.aws.amazon.com/kms/latest/developerguide/key-policy-modifying.html "AWS KMS key-policy modification"
