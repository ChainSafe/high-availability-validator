# How to prevent a double vote when the database lies

## Reply to the reviewer

The sealed bundle fixes the database address and credentials, and each signer checks the server’s identity over TLS. That makes a clone use the same database. Your concern still applies if that database erases a vote or shows two signers different histories.

We propose making the signers each other’s witnesses. For each new block proposal or attestation they would take three steps.

1. The signer reserves the exact request using the database’s strongly consistent compare-and-swap.
2. The signers make a strongly consistent update of their own. Each approving peer checks the request against the history it protects in its enclave and records its decision before replying. A quorum must commit the same update for that validator.
3. Once the requesting signer verifies the quorum’s commitment to that exact message, it signs with the full validator key. If the database reports success but the signer cannot confirm the quorum commit, it leaves the request unsigned.

For example, in a group of three, A can count its own approval and B’s to commit a vote. Suppose the database erases the record after A signs and accepts a conflicting vote from C for the same target epoch. C still needs A or B to commit the second vote. Both remember the first and refuse.

If too few signers can verify the history, the group skips the duty. The current signer implements the database step. The quorum commit and its restart protocol still need to be built and tested.

## Requirements for release

- **Signing.** Each peer must check the slashing rules, including surround votes across epochs. Its signed approval identifies the group, validator, network, duty, signing root and the prior state it checked. A retry needs proof of approval for that same message. An approval still counts if a request times out or a signer crashes before returning the validator signature.
- **Membership and recovery.** The bundle binds the validator key to one group. Although members share the validator key, each approves requests with its own attested voting key. The host must be unable to copy that voting identity or roll back its record. A restarted member that lost its state gets a fresh identity. The surviving quorum must transfer earlier decisions and retire the old membership before the new group votes. Losing that quorum’s state can halt new signing indefinitely. Any older signer able to use the key without peer approval must also be accounted for before migration.
- **Acceptance test.** Give two signers conflicting requests while the database shows each a different history and reports that both writes succeeded. At most one of those messages may receive a valid Ethereum signature. Repeat with extra signer copies, lost peer replies and member replacements. [Recorded rollback cases](../specs/security-findings.md)

Further detail is in the [protocol notes](<../research_notes/Signer safety against malicious storage/quorum_security.md>), [recovery analysis](<../research_notes/Signer safety against malicious storage/recovery_security.md>) and [TODO item 37](../TODO.md).
