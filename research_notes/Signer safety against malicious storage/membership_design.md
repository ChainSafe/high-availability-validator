# Signer membership

## TL;DR

Use three signer voters and require two approvals. Each launch gets a fresh attested voting key. Copying the bundle gives a clone no vote. Replacements join through a handoff authorized by the existing quorum. Losing that quorum stops admission; the database cannot create a replacement group.

Design proposal; not implemented.

## Bootstrap and identity

- Start three enclaves across separate failure domains. Each generates a voting key in protected memory, separate from the shared validator keys. Never export or seal voting keys for reuse.
- Verify their attestations, then bind their public keys, quorum size and network into the authenticated bundle. Its configuration hash identifies the group. Provisioning must bind each validator key to only one group; importing active keys requires a safe handover.
- Attestation establishes eligibility; membership establishes voting rights. Count distinct member keys, never processes or reachable endpoints. Keep the threshold at two even when members disappear.
- Every approval identifies its group and membership configuration. Full-key signing code requires a valid quorum approval from that group.

## Replacing members

Use the complete [Nimble reconfiguration protocol, §5.2](https://www.usenix.org/system/files/osdi23-angel.pdf), adapted to the signers' authorization state:

1. **Prepare:** launch a replacement roster with fresh voting keys. New members cannot vote yet. For the initial implementation, replace the voting roster as a whole; old and new voting identities are disjoint.
2. **Retire:** an old majority permanently stops issuing approvals, certifies its retained state and the same successor roster, and erases its voting keys. A member cannot authorize two successors.
3. **Transfer:** initialize a new majority with matching state that verifiably extends every participating old member's state. Include approvals whose final validator signature was never returned. Missing evidence blocks activation.
4. **Activate:** new members verify the old retirement certificate, new initialization certificate and state-transfer proofs before voting. Retries repeat the same transition; they never undo retirement.

Signing pauses during the handoff. The coordinator and database can interrupt it but cannot authorize competing successors. An isolated old minority cannot obtain new quorum approvals; previously issued approvals remain covered by the transferred state.

## Restart and recovery

A restarted process gets a new voting identity and follows the same admission path. It may load database history, but database contents never grant membership.

Boot floors can exclude forgotten pre-boot signing history. They must also apply to peer approvals, alongside the future-time check. Approvals issued during startup still need protection. The initial handoff transfers authorization state without trimming it; using boot floors to reduce that transfer needs a separate proof.

With two surviving voters, replace the group before another failure. Without an old quorum or a completed handoff, this design cannot automatically recover membership. Boot floors do not prove that a supposedly dead group has stopped. Attestation duties may also remain blocked until the justified source reaches the boot epoch.

## Required boundary

The supported TEE configuration must prevent copying or restoring a voting key together with stale memory. A two-of-three quorum assumes correct enclave execution; it does not tolerate a voter that can approve conflicting requests.

Implementation and validation are tracked in [TODO item 37](../../TODO.md), including competing replacements, interrupted handoffs, delayed approvals and replayed membership records.
