# Handoff: registration content policy (fee recipient and gas limit)

Paste everything below the line into a fresh session in this repository.

---

Build the content policy for builder registrations in the remote signer: the signer signs a registration
only if its fee recipient and gas limit match values sealed in the encrypted bundle. This is root
`TODO.md` item 45.

## Why

Today `VALIDATOR_REGISTRATION` is ordinary signing with no content check
(`specs/remote-signer/06-cli-api.md`: "`signing` role, content not checked";
`packages/remote-signer/src/api/signMessage.ts`). A compromised host or validator client can therefore get
a registration signed that sends block rewards to its own address.

We have publicly committed to closing this (`specs/proposals/lido-lego-rfp-12209.md`, RFP appendix row 6):
"Sealed in the bundle; a change is a new bundle approved for release. Mismatched registrations rejected."
The RFP requirement it answers: fee recipient and similar settings cannot change without an explicit
manual confirmation, and the signer rejects builder registrations that do not match. It must be built
before we publish appendix results.

## Goal

With a policy in the bundle, no caller holding any API token can obtain a signature over a registration
whose fee recipient or gas limit differs from the sealed policy. Changing the policy requires a new bundle
built on the trusted machine. Nothing in `LaunchConfig`, flags on the host, or the API can alter it.

## Read first

- `AGENTS.md`.
- `specs/remote-signer/README.md`: D1, D4, D21 ("No content policy in `Signer`"), Q4 (security-critical
  config lives in the bundle).
- `specs/remote-signer/02-signer.md` (sign pipeline, "Flow: Fixed domain"), `04-secrets.md` (bundle
  payload), `06-cli-api.md` (authentication, roles, error mapping).
- Code: `packages/remote-signer/src/api/signMessage.ts` and `api/server.ts`,
  `src/bundle/types.ts` and `bundle/payload.ts` (payload shape and validation),
  `src/cli/payloadArgs.ts` (plaintext flags that must produce the same `SignerConfig` as a bundle),
  `src/cli/cmds/bundle.ts` (`bundle create`, `bundle inspect`),
  `packages/signer/src/signer.ts` (`signValidatorRegistration`, `signProposerPreferences`).

## Work

1. **Policy shape.** A default fee recipient and gas limit, with per-validator overrides, in the bundle
   payload. Decide exact-match versus bounds for gas limit. Validate strictly at bundle load: unknown
   fields rejected, addresses well-formed, overrides only for keys in the bundle.
2. **Enforcement.** Check every registration against the policy before signing. Refuse on mismatch.
3. **Timestamp bound.** Item 45 also lists a timestamp bound. Refuse registrations dated beyond the
   signer's clock plus a tolerance, using the injected clock and never the host's.
4. **Other messages that carry these settings.** `PROPOSER_PREFERENCES` (Gloas) is already parsed in
   `signMessage.ts`. Confirm from the consensus specs which signable messages carry a fee recipient or gas
   limit on each supported fork, and apply the same policy to each. Say plainly what the signer cannot
   check (for example the fee recipient inside a locally built block) and why.
5. **CLI.** Flags in `payloadArgs.ts` so plaintext mode and `bundle create` give the same config, and
   `bundle inspect` shows the policy.
6. **Errors and metrics.** Pick the HTTP status and error code for a policy refusal by checking how
   Web3Signer and the remote-signing API specification treat refused requests; do not guess. Add a counter
   for refusals by reason.
7. **Devnet.** The kurtosis configuration must set a policy that matches what its validator clients send,
   or registrations will start failing there. Run it and confirm.

## Decisions to bring back to me, not to settle silently

- **Where the check lives.** D21 says `Signer` has no content policy. Either the check goes in the
  application (`@chainsafe/remote-signer`), or D21 changes and the library enforces it so embedded users
  get it too. Recommend one.
- **No policy in the bundle.** Inside a TEE: refuse to boot, refuse all registrations, or allow them? I
  expect fail-closed; confirm and say what happens under `--tee none`.
- **Gas limit:** exact value or a range.
- **Exits.** They need the `admin` bearer token today (`signMessage.ts`, role check). The RFP also speaks
  of rejecting exits "that do not match these settings". Is the role enough, or do we want a per-validator
  exit permission in the bundle? Out of scope to build here; give me a recommendation.

Proceed with a sensible default where you can, and list each choice in your report.

## Rules

- Protocol claims (message contents per fork, API status codes) need a primary source. Nothing from memory.
- Follow `AGENTS.md`: ES modules with `.js` imports, named exports, biome formatting.
- Run `pnpm lint`, `pnpm check-types` and `pnpm test:unit` before reporting.
- Do not commit or push. Leave changes in the working tree.

## Deliverables

- Implementation with unit tests mirroring `src/`: matching and mismatching fee recipient, gas limit at
  and outside the limit, per-validator override, key with no policy, future timestamp, malformed policy
  rejected at bundle load, plaintext flags and bundle giving identical config, every other covered
  message type.
- Spec updates: `02`, `04`, `06` (the "content not checked" line), and D21 in the README if it changes.
  Terse, tables over prose.
- Root `TODO.md`: update item 45 and add any follow-up there. It is the only task tracker.

## Report back

What is enforced and on which message types, what cannot be checked and why, the decisions or defaults
taken, test results, and whether the devnet still registers with builders.
