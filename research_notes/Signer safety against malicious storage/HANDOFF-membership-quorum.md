`codex resume 01a25244-4a9a-79b0-8ee8-645d8a88bfe7`

# Handoff: membership and quorum security

## TL;DR

Refine the membership design and peer-approval protocol. The database is potentially malicious. Signing follows **database CAS → signer quorum commitment → full-key signature**. The signers act as each other's witnesses. Neither protocol is implemented or fully validated. Continue the design; do not start implementation yet.

## Working instructions

Work in `/Users/matthewkeil/dev/chainsafe/high-availability-validator`. Follow [AGENTS.md](../../AGENTS.md). Keep explanations short, lead with the conclusion, and use concrete failure examples. The user finds long explanations hard to follow.

Do not edit the public reply or proposal unless asked. Its wording is settled for now, including “synonymous with obtaining threshold quorum.” Focus on the underlying design.

Inspect the current diff before editing. Preserve unrelated changes, including the staged proposal and the apparent move of the report into this research directory. Commit focused documentation changes using Conventional Commits; never merge GitHub PRs.

## Read first

1. [membership_design.md](membership_design.md): current candidate, approximately one page.
2. [quorum_security.md](quorum_security.md): protocol research and counterexamples.
3. [recovery_security.md](recovery_security.md): recovery assumptions; some conclusions need narrowing as described below.
4. [Security findings](../../specs/security-findings.md): SF-01 and SF-02 reproduced conflicting signatures under live rollback; SF-03 remains unverified against a live PostgreSQL cluster.

The candidate uses three voters, two approvals, fresh voting keys for each launch, a pinned initial group, and Nimble-style retirement/state transfer/activation. Whole-roster replacement and loss-of-quorum behavior are **candidate choices to refine**, not settled requirements. The validator key remains whole inside every signer.

## Important correction to preserve

Forgotten **pre-boot signing history** can be safely excluded by conservative boot floors:

- Block slot greater than the boot slot.
- Attestation target greater than the boot epoch; source at least the boot epoch.

This relies on authenticated clock bounds, future tolerance, and earlier authorizations obeying the future-time check and `source <= target`. Apply the same checks to peer approvals. The implementation was inspected on `feat/boot-slashing-floor`; recheck its current status.

Do not repeat the blanket claim that lost signing history always prevents recovery. Distinguish it from lost **membership authority**. A database read cannot prove that an old group has stopped, and boot floors do not cover approvals issued after startup. Attestation recovery may wait indefinitely for the justified source to advance.

## Refinement scope

- **Bootstrap:** specify how provisioning binds each validator to one group, authenticates voting identities, and prevents replayed bundles or alternate configurations from creating another authority. State who is trusted to enforce this.
- **Peer commitments:** define the per-validator state machine and signature-release condition. Cover conflicting concurrent requests, surround votes, pending approvals, identical retries, lost replies and crashes. Explain progress after split approvals; majority acknowledgements alone are not a complete protocol.
- **Handoff:** define certificates, retirement, activation and retries at every interruption point. Show why competing successors and isolated old members cannot create conflicting approvals. Assess whole-roster replacement's availability cost before retaining it.
- **Recovery:** determine what boot floors allow a replacement to discard and what post-boot state it must obtain. Separate ordinary replacement from total quorum loss; explicitly bound any recovery mechanism's authority over old instances.
- **TEE assumptions:** establish whether voting identities and memory can be cloned, snapshotted or migrated on supported platforms. Already-provisioned old signers retain full keys; revoking future key release does not disable them.

Use [Nimble §5](https://www.usenix.org/system/files/osdi23-angel.pdf) as a reference, not proof of this Ethereum adapter. Its application-storage integration has additional consistency assumptions; do not treat it as a wrapper that automatically fixes arbitrary database behavior.

## Deliverable

Refine the two design notes, reconcile contradictory recovery statements, and provide a compact protocol/state-transition description with safety arguments and representative failure traces. Clearly separate established properties, design choices and unresolved assumptions. Keep status and validation follow-ups in [TODO item 37](../../TODO.md), the sole task tracker. Return a short summary of decisions and remaining gaps.
