# Handoff: audit the `@lodestar/tee-platform` design

You are auditing an interface design before anything is built on it. Do not implement. Do not fix the code. Report findings.

## Context

- Repo: high-availability Ethereum validator client and remote signer. Read `AGENTS.md` first.
- Branch `feat/platform-refactor`, worktree `.worktrees/platform-refactor`.
- `packages/tee-platform` is a new package: interfaces and stubs only. Every factory throws `NotImplementedError`. It is meant to let both `@chainsafe/remote-signer` and `@chainsafe/ha-validator` run in a TEE on several platforms through one `Platform` interface (inside the TEE) and an optional `PlatformHost` (outside, untrusted).
- The only working TEE code is the Nitro Enclaves proof of concept in `packages/remote-signer/src/{platform,forwarder,bundle,cli}`. It is a POC, not a template: judge the new design from first principles, not by how closely it matches the POC.
- `specs/remote-signer/*` is partly stale. Use it as a guide, not as fact.

## Read

1. `packages/tee-platform/README.md`, then every file under `packages/tee-platform/src` (about 35 small files).
2. `specs/research/tee-platform-boundary.md` (reasoning, per-platform matrix, open items P1–P11, sources) and `specs/research/tee-platform-survey.md` (platform ranking, open items O1–O12). Items marked **Unverified** there are not established.
3. The POC directories above, to learn what a real implementation needs.
4. `packages/clock/README.md` for what the clock consumer requires of a platform.

## Target platforms

`nitro-enclave` (built as POC), `azure-aci` (SEV-SNP confidential containers), `gcp-confidential-space` (TDX), `nitro-sandbox`, `sev-snp` (bare metal, QEMU/KVM), `tdx` (bare metal, QEMU/KVM), `none` (plain process, dev and test).

## Questions to answer

For each platform, walk every member of `Platform` and `PlatformHost` and decide whether it can be implemented as typed, with what mechanism, and what it would force the caller to know about the platform. In particular:

| Area              | Check                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Attestation       | Does `attest({publicKey, nonce}) → Evidence` fit every platform's binding (Nitro named fields, 64 bytes of report data on SNP and TDX, token nonces and audience on Confidential Space, the JWK-set hash ACI's key release expects)? Is anything a verifier needs missing (certificate chain, event log, collateral, token audience)? Is `EVIDENCE_FORMATS` the right set? |
| Keys              | Does `PlatformKey.unwrap(wrapped, context)` fit AWS KMS with an attestation recipient, Azure Secure Key Release (which exports a key), Cloud KMS behind a token exchange, and a broker such as Trustee? Is one `PlatformKeyService` per platform enough, or can one deployment need two? Where do cloud credentials come from on each platform?                            |
| Secrets           | Is one `SecretEnvelope` format workable for every key service? What does the envelope need to carry per service? Does `SecretSource.fetch(name)` cover launch-delivered, file and object-store cases? What stops substitution and replay, and what does not?                                                                                                               |
| Network           | Inbound and outbound TCP and UDP on every platform, including inbound on Nitro Sandboxes and port exposure on ACI and Confidential Space.                                                                                                                                                                                                                                  |
| Launch            | Can `launch.config(): Uint8Array` be delivered on every platform within its size limits? Which platforms can supply `measured()` and in what form? Does `LaunchSpec` fit `nitro-cli`, the Sandboxes API and a QEMU command line?                                                                                                                                           |
| Lifecycle         | Logs, readiness and stop on managed platforms versus bridged ones.                                                                                                                                                                                                                                                                                                         |
| Clock and entropy | Is the `Trust` value for each platform's counter and entropy source supported by a primary source? Is a three-value `Trust` enough?                                                                                                                                                                                                                                        |
| Host half         | Are launcher, channel and services the right split? Does anything on the host need to be trusted? Does TDX's quote service fit `evidence-helper`?                                                                                                                                                                                                                          |
| Consumers         | What does `ha-validator` need that `remote-signer` does not (beacon node connections, many outbound streams, anything else)? Does the interface cover it?                                                                                                                                                                                                                  |
| Packaging         | Can host-side code be kept out of the TEE image? Does the package follow the porting rules in `AGENTS.md`?                                                                                                                                                                                                                                                                 |

Also look for what is missing altogether: a capability some platform needs that has no place in the interface.

## Rules

- Verify every platform claim against a primary source (vendor documentation, specifications, kernel or project source) fetched now. Never rely on memory, and do not treat the research docs as proof: they are the thing under audit. Mark anything you could not verify as **Unverified**.
- Separate what you confirmed from what you inferred.
- Do not soften a finding because the design looks deliberate. If a platform cannot implement a member as typed, say so.
- Keep the report terse: tables, short lists, no recap of the design.

## Deliverable

Write `specs/research/tee-platform-audit.md`, in the style of the other files in `specs/research` (a "Checked <date>" line, `[A#]` citations, a sources list):

1. A verdict per platform: fits, fits with changes, or does not fit.
2. Findings, most severe first. Each one: the interface member, the platform, what breaks, the evidence, and the smallest change that fixes it.
3. Missing capabilities.
4. Claims in the two research docs that you found wrong or could not verify.

Add one row or update the "TEE platform expansion" row in the root `TODO.md` linking the audit. Do not commit unless asked.
