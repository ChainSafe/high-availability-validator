# How to prevent a double vote when the database lies

## Reply to the reviewer

Thanks for raising this. We treat the database as potentially untrusted. Its endpoint and credentials are sealed in the bundle, and the enclave authenticates the server over TLS, so a clone using the same bundle still reaches the same database. You’re right that the database can replay an old record or show different signers different histories, even if the records are encrypted. The per-key and boot floors cannot tell a signer about a vote it never saw.

Our full-key design requires two commits before signing a new block proposal or attestation. The signer already reserves the request with a database compare-and-swap. The planned second commit is a strongly consistent update among the signers themselves. Each approving peer checks the exact request against the signing history it protects in enclave memory and records its decision before replying. Once the requesting signer verifies that a majority of the registered peers has committed the same signing root, it produces the Ethereum signature with the full validator key.

A conflicting vote would need approval from at least one peer that recorded the first vote. This depends on distinct peer identities that the host cannot copy or restore with old state. A clone gets no extra vote, and a signer that loses its history must rejoin through a surviving quorum. If that quorum cannot confirm the history, new signing stops for that validator. We’d welcome scrutiny of those membership and recovery rules.

## Requirements for release

- **Signing.** Each peer must check the slashing rules, including surround votes across epochs. Its signed approval identifies the group, validator, network, duty, signing root and the prior state it checked. A retry needs proof of approval for that same message. An approval still counts if a request times out or a signer crashes before returning the validator signature.
- **Membership and recovery.** The bundle binds the validator key to one group. Although members share the validator key, each approves requests with its own attested voting key. The host must be unable to copy that voting identity or roll back its record. A restarted member that lost its state gets a fresh identity. The surviving quorum must transfer earlier decisions and retire the old membership before the new group votes. Losing that quorum’s state can halt new signing indefinitely. Any older signer able to use the key without peer approval must also be accounted for before migration.
- **Acceptance test.** Give two signers conflicting requests while the database shows each a different history and reports that both writes succeeded. At most one of those messages may receive a valid Ethereum signature. Repeat with extra signer copies, lost peer replies and member replacements. [Recorded rollback cases](../specs/security-findings.md)

Further detail is in the [protocol notes](<../research_notes/Signer safety against malicious storage/quorum_security.md>), [recovery analysis](<../research_notes/Signer safety against malicious storage/recovery_security.md>) and [TODO item 37](../TODO.md).
