# Handoff: continue building `@lodestar/tee-platform`

## Goal

One provider-agnostic `Platform` interface that lets `@chainsafe/remote-signer` and `@chainsafe/ha-validator` run inside a TEE on several platforms, with an optional untrusted `PlatformHost` outside. Build the shared parts once, then one platform at a time, starting with what can be tested without buying hardware.

## State

- Branch `feat/platform-refactor`, worktree `.worktrees/platform-refactor`. Read `AGENTS.md` first.
- `packages/tee-platform` holds interfaces and stubs only. Every factory and stub throws `NotImplementedError`. Start with its `README.md`.
- No package depends on it yet. The working Nitro Enclaves code is the proof of concept in `packages/remote-signer/src/{platform,forwarder,bundle,cli}`.
- Reasoning and sources: `specs/research/tee-platform-boundary.md` and `specs/research/tee-platform-survey.md`. Items marked **Unverified** are not established.
- If `specs/research/tee-platform-audit.md` exists, read it and apply its findings to the interfaces before building on them.
- Tracker: root `TODO.md`, row "TEE platform expansion".

## Decisions already made

| Decision       | Detail                                                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build order    | Nitro Enclaves (POC exists), Azure confidential ACI, GCP Confidential Space, Nitro Sandboxes, bare metal SEV-SNP, bare metal TDX                   |
| Not targets    | SGX (dropped); raw confidential VMs on the clouds (nothing first-party pins our image)                                                             |
| Provider trust | Accepted and documented per platform, stated per capability through `Trust`                                                                        |
| Capabilities   | Each is native or bridged; the application cannot tell which                                                                                       |
| Keys           | `PlatformKeyService` per release service, not per platform; composed onto the platform with a per-platform default                                 |
| Secrets        | One `SecretEnvelope` format; `PlatformSecret<T>` pairs a `SecretSource`, the key the envelope names, and a `decode`. A secret may have its own key |
| Storage        | No platform has rollback-protected storage. Stores go over `platform.network`; there is no storage capability                                      |
| Time           | The platform supplies only an elapsed counter. Wall time comes from `@lodestar/clock`                                                              |
| Launch config  | Opaque bytes; each application parses and validates its own                                                                                        |

## Open decisions (ask the user, do not guess)

| ID  | Question                                                               |
| --- | ---------------------------------------------------------------------- |
| P1  | First platform to build after Nitro. Recommendation on file: Azure ACI |
| P2  | Key broker for bare metal: Trustee or our own, and where it runs       |
| P3  | Rollback anchor for self-hosters with no cloud store                   |
| P4  | Whether the application needs measured launch parameters               |

See "Open items" in the boundary doc for P5–P11.

## Suggested order of work

Each step should leave the repo building and tested. Stop and confirm with the user before step 4: it is the first one that changes `remote-signer`.

1. **Secrets, locally testable.** Specify and implement the `SecretEnvelope` encoding and `PlatformSecret.open()`, the `passphrase` key service and the `file` source. The POC's `bundle/envelope.ts` and `bundle/keyRelease.ts` are the starting point.
2. **Native capabilities and the `none` platform.** Implement `src/native` and `platforms/none`, so an application can run on the package outside a TEE.
3. **Bridge.** Specify the protocol over `Channel` with four independent services, then implement bridged clients and host services. The POC forwarder (`forwarder/protocol.ts`, `forwarder.ts`, `channel.ts`, `datagram.ts`) already contains all four mixed together.
4. **Nitro Enclaves on the package.** Move the POC's platform, launcher and KMS release behind the new interfaces, then switch `remote-signer` to depend on `@lodestar/tee-platform` and delete what moved. Behaviour must not change; the existing tests are the check.
5. **Next platform (P1).** Attester, key service, and a probe run on the real platform to settle the Unverified items for it, as was done for Nitro.
6. **`ha-validator`.** Adopt the package once `remote-signer` runs on it.

## Rules

- Work from first principles. The POC and `specs/remote-signer/*` are guides, not templates; parts of the spec are stale.
- Verify every platform or security claim against a primary source fetched now. Never rely on memory. Mark what you could not verify.
- Do not refactor more than the current step needs. Ask before changing a decision in the table above.
- Specs are terse: tables, interfaces, mermaid. Update the boundary doc when an interface changes, and the `TODO.md` row when status changes.
- Follow `AGENTS.md`: library packages are `@lodestar/*`, depend on this repo's packages with `workspace:^`, root tooling stays in sync with lodestar, conventional commits. No AI attribution or co-author lines in commits. Commit only when asked.
- Host-side code (launchers) must stay importable without pulling it into the TEE image, and the reverse.

## Verify

```bash
pnpm --filter @lodestar/tee-platform check-types
pnpm --filter @lodestar/tee-platform build
pnpm exec biome check packages/tee-platform
pnpm vitest run --project unit packages/tee-platform
```

## Known issues

- Repo-wide `pnpm lint` fails on formatting in files outside this package (`enclave/`, `infrastructure/`, a workflow). Not caused by this work.
- Native bindings and their tests are Linux only; on macOS cross-compile or skip.
- The local Node version may be slightly below the `engines` range; pnpm warns and continues.
- Live checks on AWS, Azure and GCP need credentials the session may not have. Say so instead of guessing results.
