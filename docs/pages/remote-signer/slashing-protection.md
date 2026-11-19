# Slashing protection

A validator is slashed for signing two different blocks for the same slot, or two attestations that conflict (same target epoch with different content, or one surrounding the other). The signer makes that impossible for the keys it holds, as long as its records are intact.

## How it works

For every block and attestation, before signing, the signer:

1. Reads the key's record.
2. Refuses if the new message conflicts with what the record says was signed.
3. Writes the new entry.
4. Only then signs.

If the write fails, nothing is signed.

| Message     | Refused when                                                                                                                                                                                                                |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Block       | A different block was signed at that slot; or the slot is at or below the oldest slot the record still covers                                                                                                               |
| Attestation | A different attestation was signed for that target epoch; or it surrounds, or is surrounded by, a signed one; or its source or target is below the oldest epochs the record still covers; or its source is after its target |
| Either      | It is for a slot that has not started yet (`EARLY_SIGNING_ATTEMPT`)                                                                                                                                                         |

Signing the exact same message again is allowed.

A refusal is HTTP `412` and is counted in `signer_sign_requests_total` with `result="SIGNING_REFUSED"` or `"EARLY_SIGNING_ATTEMPT"`.

Other message types (randao, sync committee, aggregation, registrations) are not slashable and have no record.

## Where the records are

| Mode                              | Location                               |
| --------------------------------- | -------------------------------------- |
| Plaintext                         | `<dataDir>/slashing/`                  |
| Bundle with `--store.type file`   | `<store.dir>/slashing/`                |
| Bundle with `--store.type memory` | Memory only. Lost at exit. Tests only. |

## Rules

- **Never delete or restore an old copy of the data directory** while its keys are active. The signer would no longer know what it signed.
- **One signer per data directory, one data directory per key.** The same keys in two signers with separate directories is exactly the double-signing setup.
- **Fresh keys only.** There is no import of slashing protection from another client (EIP-3076) yet. If a key has signed anywhere else, do not load it.
- **Keep the machine's clock synchronized.** Without a TEE the signer trusts the system clock to decide what "the future" is.
- The directory is tied to one network. Starting on it with another network is refused.

## History

Unless `--history false`, the signer also writes a log of everything it signed under `history/`, as EIP-3076 files, in batches. It is an audit trail and the future source for export; it is not what protects you. `--history.retention <days>` deletes old files; the default keeps everything.

A history write that fails never blocks signing. It is counted in `signer_history_segments_total{result="error"}`.

## Moving a key off this signer

There is no export command yet, so there is no supported way to carry this signer's records to another client. Treat a key loaded here as staying here until export exists.
