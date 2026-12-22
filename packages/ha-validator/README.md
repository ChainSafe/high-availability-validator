# @chainsafe/ha-validator

High availability Ethereum validator client.

**Status: scaffold. It type-checks; it has never run.** Work is tracked in
[#28](https://github.com/ChainSafe/high-availability-validator/issues/28).

## Layout

| Path                                                                                      | What                                                                                         | Origin                                           |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `src/validator.ts`                                                                        | Composition root: builds every service                                                       | Lodestar v1.51.0, rewired onto `Signer`          |
| `src/services/*Duties.ts`                                                                 | Poll and cache duties per epoch                                                              | Lodestar v1.51.0, unchanged                      |
| `src/services/{attestation,block,syncCommittee,ptc,inclusionList,proposalPreferences}.ts` | Per slot: produce, sign, publish                                                             | Lodestar v1.51.0, unchanged                      |
| `src/services/validatorStore.ts`                                                          | Validator registry, proposer config, duty checks. Every signature goes to `@lodestar/signer` | Lodestar v1.51.0, signing rewritten              |
| `src/chain/`                                                                              | Slot clock and epoch helpers                                                                 | Copied from `@lodestar/state-transition` v1.51.0 |
| `src/beacon/`                                                                             | Multi-node beacon layer                                                                      | New, stub (#30)                                  |
| `src/duty/`                                                                               | Produce / sign / publish split                                                               | New, sketch (#29)                                |
| `src/keys/`                                                                               | Key loading into the `Signer`                                                                | New, stub (#34)                                  |
| `src/health/`                                                                             | Readiness probes                                                                             | New, stub (#40)                                  |

## Not copied from Lodestar

- `slashingProtection/`, `repositories/`, `buckets.ts`: replaced by `@lodestar/signer` and its stores.
- `util/externalSignerClient.ts`, `services/externalSignerSync.ts`: see #35.
- CLI, keystore handling and keymanager server (they live in Lodestar's CLI package): see #44, #34, #39.
- Tests: see #42.
