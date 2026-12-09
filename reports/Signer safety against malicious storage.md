# How to prevent a double vote when the database lies

## Reply to the reviewer

Thanks for raising this. The database endpoint and credentials are sealed in the bundle, and the enclave authenticates the server over TLS. A clone using the same bundle reaches the same database. You’re right that the database can still show two signers different histories. The per-key and boot floors cannot tell a signer about a vote it never saw.

Our full-key design requires two commits before signing a new block proposal or attestation. We’ve implemented the database reservation using compare-and-swap. The planned second commit is a strongly consistent update among the signers themselves. Each approving peer checks the exact message against the history it protects in its enclave and records its decision. The requesting signer uses the full validator key only after it verifies that a majority of the registered signers has committed that signing root.

For example, if A and B commit a vote in a group of three, C still needs A or B to approve a conflicting vote for the same target epoch. Both remember the first vote and refuse, even if the database has erased it.

This requires distinct voting identities that the host cannot copy or restore with old state. A clone gets no extra vote. A signer that loses its history must rejoin through a surviving quorum. If the group cannot verify that history, it stops authorizing new blocks and attestations for that validator. We’d welcome scrutiny of the design, especially those membership and recovery rules.

## Requirements for release

- **Signing.** Each peer must check the slashing rules, including surround votes across epochs. Its signed approval identifies the group, validator, network, duty, signing root and the prior state it checked. A retry needs proof of approval for that same message. An approval still counts if a request times out or a signer crashes before returning the validator signature.
- **Membership and recovery.** The bundle binds the validator key to one group. Although members share the validator key, each approves requests with its own attested voting key. The host must be unable to copy that voting identity or roll back its record. A restarted member that lost its state gets a fresh identity. The surviving quorum must transfer earlier decisions and retire the old membership before the new group votes. Losing that quorum’s state can halt new signing indefinitely. Any older signer able to use the key without peer approval must also be accounted for before migration.
- **Acceptance test.** Give two signers conflicting requests while the database shows each a different history and reports that both writes succeeded. At most one of those messages may receive a valid Ethereum signature. Repeat with extra signer copies, lost peer replies and member replacements. [Recorded rollback cases](../specs/security-findings.md)

Further detail is in the [protocol notes](<../research_notes/Signer safety against malicious storage/quorum_security.md>), [recovery analysis](<../research_notes/Signer safety against malicious storage/recovery_security.md>) and [TODO item 37](../TODO.md).
