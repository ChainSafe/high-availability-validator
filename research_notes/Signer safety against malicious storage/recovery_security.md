# Recovery, authority continuity, and the malicious-storage boundary

## What is achievable after every trusted process loses its volatile state?

### Takeaway

Safety remains achievable by refusing new authorizations. Recovery with continued signing needs evidence that cannot be rolled back with the database, or a separately proven way to make every possible forgotten signature irrelevant to every future permitted signature. An encrypted backup, valid old receipt, or apparently empty database supplies neither by itself.

### Cited Findings

- The repository already reproduces conflicting block signatures after removal of an unseen peer reservation (SF-01) and after rollback preserving the maximum slot (SF-02). Both reproductions kept signers running, so a restart-only floor cannot address them. — [Security findings](../../specs/security-findings.md)
- Nimble keeps endorsement authority in volatile TEEs. Its instance identity derives from initial endorser public keys; clients retain that identity. Majority loss through actual crashes destroys liveness: endorsers cannot restart. A partition instead causes temporary unavailability while quorum is unreachable. Reconfiguration requires old-quorum finalization, key erasure, and checked state transfer to a new quorum. Its disaster discussion permits explicit customer acceptance of a snapshot while acknowledging possible lost freshness. That option is not a slashing-safety recovery guarantee. — [Nimble §§5.1–5.2, 9.1](https://www.usenix.org/system/files/osdi23-angel.pdf)

### Inferences

- **Indistinguishability argument:** compare execution A, where persisted state is `S` and no later signature occurred, with execution B, where the system advanced beyond `S`, released signature `x`, lost all trusted volatile memory, and the attacker restored `S`. If all reboot inputs and trusted observations are identical, the recovery program cannot distinguish A from B. Any request `y` it permits in both executions is unsafe whenever `x` conflicts with `y`. Randomness does not prove that the hidden signature never existed. Encryption authenticates `S`; it does not establish that B did not happen.
- This argument has a precise scope: it forbids recovering *potentially conflicting authorization* from indistinguishable state. It does not prove that all conceivable application-specific future operations are forever unsafe. A rigorously enforced disjoint future signing domain could escape the argument; the next section explains what would be needed for Ethereum.
- **Required rule:** absence, rollback, unverifiable state, insufficient authority, or an unprovable membership transition must never initialize an already provisioned validator's safety state. New signing requires a verified authorization from the validator's existing authority lineage. An exact, previously certified message can remain safe to re-sign if the certificate itself binds the complete message and is valid under that lineage; it does not authorize a new message or an empty-state reset.
- A restart may recover payload bytes from hostile storage only after independent current-state evidence authenticates the required head and the payload verifies against it. Missing payloads cause refusal even if a trustworthy digest survives. Conversely, surviving payloads without a trustworthy current head do not establish freshness.
- A single surviving witness is not automatically enough. In a three-member, two-vote authority, the two lost members could have certified a signature that the survivor never observed. Recovery must meet the protocol's actual intersection and state-transfer conditions.
- “No backups” removes recovery options; it cannot stop the attacker copying opaque ciphertext before deletion. Ordinary majority voting over restartable, rollbackable replicas simply reproduces the problem at more nodes.

### Gaps

- No safe automatic recovery procedure follows from the current sealed bundle, database CAS, volatile maximum, and boot floor. A concrete authority lifecycle is still required.
- The [extended Nimble paper](https://eprint.iacr.org/2023/761) was identified, but its PDF could not be fetched in this research pass. Claims above use the accessible OSDI paper.

## Can authenticated time and expired leases justify an empty-state rebootstrap?

### Takeaway

Time-based rebootstrap is **not established as a complete solution**. Time can help partition duties, but it must establish immutable bounds on every old key-bearing instance and unique authority for the new generation; authenticated timestamps alone do not provide either.

### Cited Findings

- Ethereum proposer slashing compares different headers with the same proposer and slot. Attestation slashing includes distinct votes with equal target epochs and strict surround relationships between source and target epochs. Its indexed-attestation verification checks indices and signatures, not ordinary attestation acceptance. The slashing path does not make a signature harmless merely because it was withheld from the chain. — [Consensus specification: proposer slashings](https://ethereum.github.io/consensus-specs/specs/phase0/beacon-chain/#proposer-slashings), [attester slashings](https://ethereum.github.io/consensus-specs/specs/phase0/beacon-chain/#attester-slashings), [indexed attestation verification](https://ethereum.github.io/consensus-specs/specs/phase0/beacon-chain/#is_valid_indexed_attestation)

### Inferences

- **Counterexample to waiting for a later target:** old vote `(source=90,target=100)` and new vote `(source=80,target=110)` form a surround pair. A target boot floor of 100 does not prevent it. Waiting a fixed duration also does not prove that the chain's justified source advanced sufficiently.
- **Conditional cross-generation proof, not a complete architecture:** suppose every previously provisioned image and instance can forever sign only block slots `≤ B` and attestation targets `≤ T`, and each enforced `source ≤ target`. A new authority restricted to block slots `> B`, targets `> T`, and sources `≥ T` cannot conflict with those old messages: block slots and target epochs differ; old targets cannot enclose newer targets; new sources cannot be below old sources. The source-order invariant must be an explicit signer rule if this proof relies on it.
- Those are *deployment-wide upper bounds*, not one restarted signer's observed maxima. They must cover cached authorizations, delayed signatures, isolated replicas, every old bundle, and every old approved key-bearing image. Old authority must be unable to obtain a renewal that overlaps the replacement's domain.
- A software check that a wall-clock lease has not expired is insufficient by itself: the host can pause execution after the check and resume later. An old authority can also release a previously created signature after expiry. Bounding the actual signed duty indices is necessary if safety depends on expiration; checking the time near a signing call does not remove this scheduling gap.
- A nonce-bound time response proves a response to that nonce, but an adversarial scheduler can delay delivery or execution. A lease proof must state clock accuracy, drift, whether elapsed time advances during suspension, accepted network delay, and conservative uncertainty intervals. If a clock estimate is `[L,U]`, a check requiring actual time before an expiry must use the appropriate upper bound; passing a new-generation start requires the appropriate lower bound. Timeout failure must stop signing.
- Even perfect time does not select one replacement group: the attacker can replay the original bootstrap input into two fresh sets of enclaves during the same time window. Both receive authentic time. Unless membership or enrollment has a nonduplicable authority, both may authorize the same new duty differently.
- Releasing a validator key once is not equivalent to revocable access. A paused old enclave already holding that full key does not lose it when a KMS policy, certificate, or lease server changes. Its code must independently enforce the permanent scope of its signing authority.

### Gaps

- No reviewed source proves this complete timed rebootstrap protocol under malicious scheduling, restart, replay, and cloned authority. The proposal should retain fail-closed quorum loss until those obligations are independently satisfied, rather than claim a fixed waiting period is sufficient.

## What concrete lifecycle preserves full-key HA without trusting storage administrators?

### Takeaway

Separate possession of the validator key from permission to sign a specific message. Use a nonduplicable, stateful authorization lineage that full-key signer enclaves must obey; hostile storage remains a transport and persistence layer that can cause an outage but cannot create authority.

### Cited Findings

- Nimble's majority argument relies on a common endorser whose trusted state machine cannot equivocate; a fresh read covers the client's nonce. A new instance receives a different initial identity. These properties depend on the trusted execution assumptions, rather than trusting the storage coordinator. — [Nimble §§4–5](https://www.usenix.org/system/files/osdi23-angel.pdf)
- CCF separates attestation of a joining node from consortium admission. Its current documented trust model trusts the service operator and the governing consortium collectively; it describes retained receipts as evidence of post-recovery truncation or forks. — [CCF threat model](https://ccf.dev/main/overview/threat_model.html)
- CCF disaster recovery starts a new network from a previous ledger; members vote on the recovered configuration and supply recovery material. This is an explicit governance process, not proof that an arbitrary restored ledger is the latest. — [CCF disaster recovery](https://ccf.dev/main/operations/recovery.html), [accepting recovery](https://ccf.dev/main/governance/accept_recovery.html)

### Inferences

The following is a proposed correction to the project's architecture, not a claim that an existing product implements the whole design:

1. **Bind enrollment once.** Each validator bundle binds the key, network, policy, and initial authority identity. That identity commits to concrete initial witness public keys, not merely a common enclave measurement or database hostname. Replaying a bundle must reconnect to this same lineage. It must not create a new authority for the same key.
2. **Make witness identity non-resurrectable.** Witness authentication keys are generated inside the approved protected execution instance. Do not seal, export, deterministically regenerate, or embed them in the original bundle. A replacement receives a new identity. Approved code must not restore an old identity with older safety state. The platform and deployment must substantiate the no-live-state-cloning assumption; an application key policy alone cannot do that.
3. **Commit authorization before signing.** Every full-key signer verifies a certificate for the exact validator, network/domain, duty, signing root, and authority lineage before invoking the signature primitive. New authorization must be committed by the trusted protocol. The witness protocol must validate its current predecessor and slashing rules; a majority of generic attestations or successful database writes is insufficient. An administrator may duplicate signers, but duplicates can obtain only mutually compatible certificates.
4. **Replace members through the existing lineage.** Reconfiguration must prove that authorized state survives and that the predecessor cannot authorize a competing successor or additional conflicting decisions. A replacement cannot become a voter by loading an old snapshot or presenting an attestation alone. Use a complete reviewed reconfiguration protocol, including interrupted transitions, rather than inventing a majority rule independently.
5. **Fail closed after authority loss.** If the necessary surviving authority or a completed safe transition cannot be proved, stop new authorizations for the affected validator. Do not count restarted witnesses as the original voters. A claimed disaster or timeout is not proof that isolated old instances are dead.
6. **Add independent recovery state only if recovery availability is required.** A provider-enforced nonrollback register/log, a suitable hardware service, or an independent quorum may anchor the latest committed authorization state. Its updates must happen before signatures escape; a periodic checkpoint leaves an unsafe gap. It must also prevent conflicting membership/enrollment, and survive the failure set claimed for availability. An anchor can store a digest, but recoverable payloads must exist elsewhere. No generic TPM, cloud database, or object-lock label proves all these requirements.

Roles still needing explicit protection:

- **Key origin and enrollment:** establish previous signing history and prevent the same key being independently enrolled into two roots. A migration from another signer requires a safe handover; “new database” does not mean “unused validator.”
- **Code approval and key release:** only code enforcing the authority check may obtain the key. Storage/host administrators must not be able to widen that policy, approve a bypass image, or rebind the bundle. The approving authority is therefore a separate root of trust, not another ordinary database admin.
- **Membership and recovery:** authority changes must preserve lineage mechanically. Human recovery approval cannot substitute for missing freshness evidence. If humans may override safety and restore stale state, the stated guarantee no longer holds.
- **Old images and bundles:** previously released full keys remain security relevant. Revocation of future release alone cannot repair an already key-bearing unsafe image. Every compatible old version must maintain the same mandatory safety gate, or a rigorously proven handover must bound its residual authority.

These changes retain full validator keys in multiple signers and do not depend on BLS threshold signing. The authorization protocol uses its own certificates; threshold validator shares would still need the same state-continuity analysis.

### Gaps

- The resulting availability statement must name the surviving authority and payload requirements. Arbitrary deletion, shutdown, or isolation of all resources cannot support a continued-signing guarantee. This is a loss of liveness while preserving the original malicious-administrator safety requirement, not a threat-model exclusion.
- CCF is not a drop-in justification for this stronger threat model. Its documented operator trust and recovery choices require additional analysis before adoption.

## Which platform facts can support the lifecycle assumptions?

### Takeaway

Use explicit platform and image policies. “TEE” does not by itself mean nonpersistent, nonmigratable, nonclonable, uniquely enrolled, or immune to replay of external ciphertext.

### Cited Findings

- AWS documents Nitro Enclaves as isolated VMs with no persistent storage; the parent cannot access enclave memory or vCPUs. It documents a unique enclave identifier and signed attestation data. Those statements do not themselves establish a complete portable anti-cloning or monotonic-state API. — [Nitro Enclaves concepts](https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave-concepts.html)
- AMD SNP ABI revision 1.58 defines `MIGRATE_MA=0` as disallowing association with a migration agent. The migration agent belongs to the guest's TCB and enforces migration policy. However, §7.4 permits a guest without an agent to export itself, and §7.7 defines self-managed import through `MSG_ABSORB_NOMA_REQ`. Thus this bit alone must not be described as disabling every migration path. — [AMD SNP ABI §§4.3, 7.4, 7.7](https://www.amd.com/content/dam/amd/en/documents/developer/56860.pdf)
- Intel's reviewed migration specification describes a migratable attribute, migration TD policy, and an extended TCB including the migration pool. It treats indefinitely stored image snapshots/jumpstart as outside that specification's scope. It does not establish that every TDX deployment permits or prevents arbitrary live-state cloning. — [Intel TDX migration specification §§2.2.3, 2.5.2, 4](https://cdrdv2-public.intel.com/839192/intel-tdx-module-td-migration-spec-348550005-change-marks.pdf)

### Inferences

- Nitro's lack of persistent enclave storage makes an external sealed backup particularly different from a surviving live witness: the backup's authenticity cannot make it current.
- For SNP, require an audited guest image and attested migration policy that excludes witness-state export/resurrection, including guest-controlled paths. For TDX, either disallow migration in the attested deployment or analyze the actual migration TD and policy. Do not infer support or guarantees from a hardware family name.
- Distinguish three attacks: copying an encrypted disk/bundle; launching additional valid enclaves with the same application key; and duplicating an active witness's private key plus volatile state. The proposed gate handles the first two through one authority lineage. The third breaks quorum intersection unless the chosen platform and lifecycle actually prevent it.

### Gaps

- This pass does not prove a concrete Nitro, SNP, or TDX deployment's no-live-state-cloning property, its clock guarantees, or all vendor/version-specific migration restrictions. These are acceptance conditions to validate against the selected platform, not assurances already established by the cited documentation.
