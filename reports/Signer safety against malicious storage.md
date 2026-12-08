# How to prevent a double vote when the database lies

## Reply to the reviewer

The sealed bundle fixes the database address and credentials, and each signer checks the server’s identity over TLS. A clone uses the same database. Suppose A and B are both running. A records a vote and signs it. If the database deletes that record before B ever sees it, B can record and sign a different vote for the same target epoch. Both compare-and-swaps can succeed. Deleting an encrypted record takes no decryption key.

We propose adding witnesses. These are enclaves registered for the validator that keep their own record of what they approve. Say two of three must record the exact vote before a signer can sign it. If witnesses 1 and 2 approve A’s vote, any pair B asks includes 1 or 2. That witness refuses the conflicting vote, even after the database entry is gone.

Each signer would keep the full validator key and use the same witness group. The host must be unable to copy a witness’s voting key or roll back what that witness remembers. If too few witnesses survive to verify the history, the signer stops signing new blocks and attestations for that key. We still need to build and test the witness protocol.

## Requirements for release

- **Signing.** The signer must verify approvals for the exact validator, network and signing root. Witnesses must check for double proposals, double votes and surround votes across epochs. An approval still counts if the signer crashes before returning the signature.
- **Recovery.** The bundle must bind the validator key to its witness group. A replacement witness gets a fresh voting key. The surviving group must pass on its history and retire the old group before the new group can approve anything. Loss of that history can halt new signing indefinitely. Migration must also account for any older signer that could still use the full key without these checks.
- **Acceptance test.** Give two signers conflicting requests while the database shows each a different history and reports that both writes succeeded. At most one of those messages may receive a valid Ethereum signature. Repeat across restarts and witness replacements. [Recorded rollback cases](../specs/security-findings.md)

Further detail is in the [protocol notes](<../research_notes/Signer safety against malicious storage/quorum_security.md>), [recovery analysis](<../research_notes/Signer safety against malicious storage/recovery_security.md>) and [TODO item 37](../TODO.md).
