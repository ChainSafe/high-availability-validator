# TODO — `@lodestar/signer`

Remaining work in the signer package. Written 2026-11-18. Excludes what PR #2 (store backends) and PR #3 (injected clock) deliver.

## Next

| # | Item | Spec | Notes |
| --- | --- | --- | --- |
| 1 | `SlashingInterchange`: EIP-3076 import and export | 03 (EIP-3076), 06 (Boot step 6), Q3 | Largest missing piece. Without import no existing validator can move onto this signer safely. Independent of both open PRs. |

## After

| # | Item | Spec | Notes |
| --- | --- | --- | --- |
| 2 | Wire the remaining metrics | 06 (Metrics) | 8 of 12 are not emitted. Small. |
| 3 | History export | 03c (Reading and export) | Read side of the history store. Needed by `remote-signer history export`. |
| 4 | End-to-end tests against real services | — | None exist. The Postgres SQL has never been executed. After PR #2 merges. |
| 5 | DynamoDB 400 KB item limit | 03c | A history segment can exceed it. Follow-up to PR #2. |
| 6 | Clock boot checks and quorum clock | 08 (O7, O8) | Follow-up to PR #3. |

## Loose ends

- SSZ header root cache hazard.
- `TODO(mkeil)` in `historyStore.ts` `add`.
- Differential test against lodestar's slashing protection exists only outside the repo; bring it in.

## Deferred (README Todos)

- Post-quantum keys.
- Stateless attestation validity checks.
- Validator registration content policy.
