# Quorum authorization for full-key signing against malicious storage

## What established construction can support the required guarantee?

### Takeaway

Require a quorum-backed authorization log before releasing any potentially slashable signature. A Nimble-style service can supply the missing state continuity while signers retain complete validator keys; this is a proposed application of an established protocol, not an already proved or implemented validator-signing protocol.

### Cited Findings

- Nimble proves linearizability of accepted receipts despite arbitrary coordinator/storage behavior, assuming correct TEEs and cryptography. Endorsers retain ledger tails in protected volatile state, generate fresh attested keys, and sign matching responses; receipts require a strict majority. Its liveness guarantee assumes an honest service and sufficiently long synchrony. — [Nimble, §§4–5.1](https://www.usenix.org/system/files/osdi23-angel.pdf)
- Its client API combines fresh-nonce reads with expected-index appends. The endorser atomically advances its hash-chain state before signing the append response. — [Nimble extended version, §§3 and 5.1](https://eprint.iacr.org/2023/761); [accessible extended PDF](https://opencryptology.org/2023/761.pdf)
- Nimble's separate application-storage integration explicitly requires linearizable application storage and appropriate process-failure/exactly-once handling when multiple processes operate on shared state. — [Nimble extended version, §3.2, “Concurrency”](https://opencryptology.org/2023/761.pdf)
- Ethereum attester slashing includes different attestations with equal target epochs and strict surround relationships; a signing policy must cover both. — [Ethereum consensus specification, `is_slashable_attestation_data`](https://ethereum.github.io/consensus-specs/specs/phase0/beacon-chain/#is_slashable_attestation_data)

### Inferences

Proposed adapter requirements, requiring their own specification and verification:

1. Bind each validator key and chain to one immutable authorization-service identity and deterministic ledger label in the authenticated key bundle. Pin a canonical initial witness configuration/service identity. The bundle must not authorize hosts to select a new service identity or fresh ledger for the same key.
2. A signer obtains the latest certified state, verifies the nonce-bound receipt, authenticates the associated slashing record or state commitment, and validates the requested duty and signing root. Missing, malformed, inconsistent, or unverifiable history means refusal, never an empty history.
3. The signer constructs an authenticated state transition containing the exact validator key, network/domain, duty metadata, signing root, predecessor state commitment, and next sequence number. It adds the requested signature intent to the protected slashing state **before** signing. The state must preserve all constraints relevant to future slashability, or use a separately justified conservative summary.
4. Append that transition at the expected next index through the established protocol. Verify a matching quorum receipt covering the correct service, configuration, ledger, index, and hash-chain tail/record. A database CAS result or generic majority of acknowledgements is insufficient.
5. Only then produce/release the validator signature for that exact authorized signing root. A failed or uncertain append produces no signature. A committed intent remains consumed even if the signer crashes before returning the signature. Retrying the same authorized message is safe; forgetting the intent after a timeout is not.
6. The signature release path must enforce these checks for every relevant request. No maintenance, recovery, raw-signing, import, or alternate endpoint may bypass authorization.

Here the authorization log is authoritative; external state bodies should be immutable authenticated data addressed by the certified commitment. Merely adding fresh Nimble reads around the existing mutable database/CAS flow does not establish the adapter's concurrency safety. Nimble endorsers certify log behavior, not Ethereum slashing semantics; those semantics remain the signer's measured responsibility.

This retains full-key signing: witness signatures authorize an action; they are not shares of the Ethereum private key. A future signing algorithm can use the same architecture without requiring that algorithm to support threshold signing. Post-quantum security of the entire deployment would additionally require suitable authorization signatures, channels, hashes, and attestation assumptions; keeping full keys does not itself establish that broader claim.

### Gaps

No cited source proves this Ethereum adapter. Its transaction schema, slashing-state representation, authentication, retry semantics, and release boundary remain engineering and verification work. Initial provisioning also needs a justified starting state: an existing validator key cannot safely be declared unused because an untrusted database presents no history. Scope assumes all actual uses of that validator key are governed by the authorized measured code.

## Which identity, restart, and cloning assumptions are indispensable?

### Takeaway

The critical property is one continuous, non-equivocating state-machine execution per admitted **witness identity**. Identical attested code and encrypted state alone do not establish it. Ordinary signer clones can remain allowed when they all use the same independently protected authorization service.

### Cited Findings

- CCF explicitly ties node identity to a process launch: failed nodes cannot restart with that identity; replacements join through reconfiguration. — [CCF consensus protocol](https://ccf.dev/main/architecture/consensus/index.html)
- The CloneBuster research distinguishes copying code/persistent state from copying live execution state. It reports that SGX restricts live cloning by design but permits multiple same-binary instances to unseal the same persisted data on one platform. It also demonstrates that monotonic-counter use alone does not generally prevent application cloning attacks. CloneBuster is a same-platform SGX mechanism, not a universal multi-platform remedy. — [No Forking Way, §§2–4](https://arxiv.org/html/2310.03002v1)
- AMD's SNP ABI makes a migration agent part of the guest TCB and exposes a policy bit disallowing association with one. A guest's report identifies its migration agent when present. — [AMD SEV-SNP ABI, §§4.3, 4.11, 7.3](https://www.amd.com/content/dam/amd/en/documents/developer/56860.pdf)

### Inferences

For the proposed adapter, require all of the following explicitly:

- Each witness generates an independent fresh voting key after launch using suitable entropy. Attestation binds that public key to the approved code and platform policy. The key is not a hostname, shared validator key, deterministic key derived from the common bundle, or reusable sealed identity.
- The witness keeps its voting key, active/finalized status, configuration, and authoritative ledger commitments inside protected state. State advancement and receipt generation are atomic with respect to other witness requests. An admission record, database row, or sealed snapshot is not authoritative rollback protection.
- A fresh launch is a new witness identity. A launch with the same measurement does not automatically gain a vote. Clients count distinct admitted public keys, not endpoints, quotes, or processes.
- After crash/state loss, the old voting identity never resumes from externally supplied state. Its replacement is admitted through the protocol using surviving authoritative state. Untrusted storage may supply bytes and proofs, but cannot establish their freshness by itself.
- Live memory/state cloning, snapshot rollback, and migration must not reproduce an admitted voting key in independent executions. A supported platform must prevent these operations for the admitted configuration, or a separately trusted mechanism must serialize them and invalidate the original execution. Merely obtaining a second attestation is insufficient. An enclave implementation that permits restoring the same voting identity with old state falls outside this construction's safety assumptions even if each restored copy executes correct code.
- The authenticated bundle must prevent creation of an independent authority for an already active validator. A malicious host can launch fresh measured witnesses, but their different service identity must be rejected. Initial admission and subsequent membership changes cannot be inferred from measurement alone.

Signer cloning is different: two copies holding the complete validator key can request conflicting authorizations, but only an authorized exact message may reach either signing primitive. A copied certificate authorizes the same message again, not a conflicting one. If a signer also hosts a witness, its witness role inherits all non-cloning constraints above.

### Gaps

This research does not establish non-clonability for the repository's complete platform/firmware/runtime configurations. That is a prerequisite to claiming safety, not a property to assume from the term “TEE.” No universal snapshot/migration solution was established. Platform policy and trusted migration code must be evaluated explicitly where used.

## When are three witnesses and two approvals sufficient?

### Takeaway

Two of three can work under the non-equivocating TEE model with a correctly implemented established protocol. It does not tolerate one witness that can issue contradictory votes after cloning or rollback, and a majority of storage acknowledgements is not agreement.

### Cited Findings

- Nimble's fixed-configuration safety argument uses intersection of majority receipt sets together with each endorser's linearizable execution. The signed responses in a receipt must agree. — [Nimble, Lemma 5.1](https://www.usenix.org/system/files/osdi23-angel.pdf)
- CCF distinguishes an early application response/transaction identifier from a committed transaction. — [CCF consensus protocol](https://ccf.dev/main/architecture/consensus/index.html)

### Inferences

For `C = {A, B, C}`, any two size-two quorums intersect. The intersection helps only if its shared identity has one continuing state and follows the protocol's history/commit rules. For the log adapter, unique committed history plus correct check-and-append transitions prevents conflicting signature intents from both being accepted. The quorum cannot merely attest that members read the same database answer.

Concrete incomplete-protocol counterexamples:

1. **Acknowledgements without reservation:** A and B both read an empty database and approve block X at slot 100. A signature is released. Storage restores the empty view. B and C approve different block Y at slot 100. B is correct but retained no authoritative reservation, so intersection did nothing.
2. **Same voting identity restored or cloned:** From empty state, copy B's voting identity/state into B1 and B2. A/B1 certify X; B2/C certify Y. Both apparent quorums contain B, but there was no shared execution. This also applies when B first votes X, crashes, and restarts with the same key and stale state before voting Y.
3. **Per-duty agreement without complete slashing rules:** Distinct target-epoch quorums can authorize attestations `(source=10,target=20)` and `(source=9,target=21)`. There is no equal-target conflict, but the second surrounds the first. All relevant cross-duty constraints must belong to the same protected per-validator state.
4. **Timeout unlock:** A witness reserves X and releases its approval, then forgets it because no final result arrived. An adversary may have retained that approval or a completed certificate. Later approval of Y can conflict with X. Reservation cleanup requires protocol evidence, not elapsed time or the absence of a client response.

A simple irrevocable local-reservation scheme can illustrate safety but can become stuck when concurrent requests split reservations. It is not a substitute for a proved protocol with defined reconciliation and reconfiguration. Use Nimble's complete protocol or a suitable consensus implementation; do not describe a newly assembled acknowledgement scheme as proven consensus.

### Gaps

These counterexamples and the adapter-level argument are original analysis, not published proofs of a new protocol. The Byzantine-witness model would require a different protocol/threshold analysis; three replicas with two votes should not be presented as tolerating one arbitrary Byzantine witness.

## How must reconfiguration and disaster recovery preserve safety?

### Takeaway

Membership changes must transfer both authority and state through a verified protocol. If the authoritative continuity needed to establish a safe continuation is lost, signing must remain unavailable for that validator key.

### Cited Findings

- Nimble reconfiguration finalizes an old quorum for a specific new configuration, initializes a new quorum to matching state, then verifies state-extension evidence before activation. Finalized endorsers stop signing and erase their keys. Configuration identity is signed; Appendix A explains why old-configuration votes cannot be reused in a new one. — [Nimble extended version, §5.2 and Appendix A](https://opencryptology.org/2023/761.pdf)
- If a majority of Nimble endorsers lose volatile state, safety remains but service progress is lost; their old identities cannot restart. — [Nimble, §9.1](https://www.usenix.org/system/files/osdi23-angel.pdf)
- CCF's ordinary reconfiguration requires quorum support from both affected configurations. Its threat-model documentation explicitly says catastrophic recovery can truncate history, so rollback evidence is not unconditional prevention after such recovery. — [CCF consensus protocol](https://ccf.dev/main/architecture/consensus/index.html); [CCF threat model, stored state](https://ccf.dev/main/overview/threat_model.html)

### Inferences

Do not replace a failed witness by giving a new process its old sealed key or by changing a configuration row in the database. Adopt the selected protocol's admission, state transfer, finalization, configuration-binding, and key-erasure rules together. Check attestation and approved code for incoming voting identities. Do not splice the Nimble finalization model into Raft membership rules without a new correctness argument.

For this application, a “recover from whichever authenticated snapshot is available” option is unsafe: authenticity says a snapshot existed, not that it contains every released signature intent. A new service identity also does not neutralize a signature previously made with the same Ethereum validator key. Thus generic CCF/Nimble disaster-recovery escape hatches that explicitly permit truncation cannot be enabled as safe signing recovery.

Reconfiguration from a surviving quorum can restore availability before failures accumulate. After sufficient state loss, a different recovery mechanism would need independent authoritative continuity proving a safe continuation and fencing prior authorities. Otherwise fail closed, including when every external backup claims an older state is current. Deleting external records can destroy availability without defeating safety.

### Gaps

The repository has no implemented or verified membership, admission, or safe-recovery protocol for this adapter. Operational operator approval alone cannot establish missing signing history. Any recovery alternative must preserve the original malicious-storage requirement and needs its own argument.

## Can witnesses also be signers, and what should the proposal claim now?

### Takeaway

Witness and signer roles may share an enclave, but they need separate identities and state semantics. Full-key signing is compatible with mandatory quorum authorization; an implementation claim must wait for a specified, validated adapter and platform assumptions.

### Cited Findings

- CCF runs an application alongside its replicated state-machine framework and provides receipts for committed transactions, illustrating that protected application execution and replication can be colocated. — [CCF threat model overview](https://ccf.dev/main/overview/threat_model.html)

### Inferences

Colocation means one admitted witness vote per independent witness identity, regardless of how many validator keys that enclave possesses. The validator-key bundle may be shared with authorized signer replicas; it must never duplicate witness voting identities. Colocation also couples failures, so distributing witness instances across failure domains matters to availability even when administrators are all untrusted for safety.

Suggested proposal correction:

Full-key mode requires a quorum-authorized, append-only slashing-state service. Before releasing any potentially slashable validator signature, measured signer code must verify that the exact signing intent and its state transition have been committed by the configured witness quorum. The construction assumes non-clonable, non-rollbackable witness identities, authenticated membership, and safe state transfer across reconfiguration. External storage may delete, replay, fork, or fabricate data; unverifiable state or loss of the required authoritative quorum causes signing to stop. This retains complete validator keys inside signers and does not require threshold Ethereum signing. The quorum protocol and signer adapter are required design work, not properties supplied by encrypted bundles, TLS, CAS, or local time floors.

### Gaps

This note is research/design input only. It adds no implementation and asserts no completed validation. Repository follow-up/status tracking belongs in the existing [root TODO.md](../../TODO.md), not in a second task list here.
