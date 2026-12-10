# Handoff: SEV-SNP step 2 — host half on rented bare metal

Paste everything below the line into a fresh session in this repository.

---

Build and test on-prem AMD SEV-SNP support for the remote signer on a rented bare-metal EPYC server,
where we control the hypervisor. This is step 2 of 2. Step 1 (`HANDOFF-sev-snp-1-aws-guest.md`) built the
in-guest evidence code, verifier, `sev-snp` platform and a key-release path for EC2 on AWS; read its results in
`specs/research/sev-snp-aws-results.md` first. If that file does not exist, stop and tell me.

## Why

We have publicly committed to an on-prem SEV-SNP release in January 2027
(`specs/proposals/lido-lego-rfp-12209.md`). The on-prem property is: we launch the guest, the hardware
measurement covers our signer image, and validator keys are released only to that measurement. AWS cannot
show this, because there AWS's firmware is what gets measured and we are never the host.

## Goal

On a server we control as root, an operator can:

1. Launch the published signer image as an SEV-SNP guest.
2. Verify offline that the hardware report's measurement equals the published one.
3. Release validator keys to that guest and to no other.
4. Run validator duties on Hoodi through it.

A changed image, a debug-enabled guest, or a host that tampers with launch inputs gets no keys.

## Read first

- `AGENTS.md`.
- `specs/research/sev-snp-aws-results.md` (step 1) and the code it added.
- `specs/research/tee-platform-boundary.md`: the "Bare metal SEV-SNP" column, Findings 2, 3, 6, 7, 9, the
  `PlatformHost` draft and decisions P1–P4.
- `specs/research/image-measurement.md`: bare-metal open items (SNP ID block, digest, ABI behaviour).
- `specs/remote-signer/04-secrets.md` (bundle, `KeyRelease`), `05-tee.md`, `05a-tee-aws.md`,
  `05d-nitro-kernel.md`, `08-clock.md`, `03d-storage-considerations.md`.
- Code: `packages/remote-signer/src/bundle/keyRelease.ts`, `src/forwarder/launcher.ts`,
  `src/platform/`, and `enclave/` (kernel and image build).
- The proposal's Design section, which states what we promised: keys released only to an attested
  measurement, a new build gets no keys until the operator approves it, rollback floors, quorum clock.

## Work

1. **Pick a server.** The survey lists Latitude (documents SNP on EPYC 9xx4 plans) and Oracle bare metal
   (E5, E6). Neither's current pricing, availability or firmware settings have been checked. Verify from
   the providers' own pages, compare, and bring me a recommendation with cost. I make the purchase.
2. **Host setup.** Kernel and firmware requirements for an SNP host, taken from AMD's and the kernel's own
   documentation. Record the exact versions and BIOS settings; operators will need them.
3. **Launch with measurement.** Start the guest under QEMU/KVM so that firmware, kernel, initrd and command
   line are all covered by the launch measurement. Compute the expected measurement offline from the build
   outputs and show it equals the one in the report. AMD's reference flow and the `virtee` tools are the
   baseline; document every deviation and its risk, as `05d` does for the Nitro kernel.
4. **Guest policy.** Decide and enforce: debug off, migration off, minimum TCB, and whether to use an ID
   block and host data to pin launch configuration. The verifier rejects anything else.
5. **Image.** Reuse the existing reproducible kernel and image work where it applies. Two clean builds must
   give the same measurement.
6. **Launcher.** The host-side process that starts, watches and stops the guest and passes unmeasured
   launch parameters. It is untrusted. The guest has native networking, so no traffic bridge is needed.
7. **Key release without a KMS.** Design and build a `KeyRelease` adapter for on-prem. The intended shape:
   the guest generates a key pair, binds the public key into a report, the operator verifies the report
   offline on the trusted machine, and wraps the bundle key to that public key. Settle these and bring them
   back before building:
   - What happens on restart: re-import each time, or seal with a measurement-bound derived key (use the
     step 1 finding on `MSG_KEY_REQ`)?
   - What an upgrade looks like for the operator, given a new build is a new measurement.
   - How this protects against a cloned guest on a second machine.
8. **Clock and entropy.** Whether the guest counter can be trusted on this hardware (SecureTSC or not) and
   what entropy source the guest uses. The quorum clock stays; the platform only states how far its counter
   is trusted.
9. **Negative tests on hardware.** Changed image, changed command line, debug policy, replayed old report,
   wrong chip, tampered certificates. Each must end in no key release.
10. **Hoodi.** Run the signer in the guest on Hoodi with an external slashing store reached over the
    network, and keep it running. Local disk is host-readable and is never used for slashing state.

## Rules

- Every claim about SNP, AMD, QEMU or kernel behaviour needs a primary source cited in the write-up.
  Nothing from memory. Mark what you could not confirm as unverified.
- Renting hardware costs money and is outward-facing. Do not order, provision or pay for anything; give me
  the recommendation and wait.
- No validator key that controls real value goes on this machine. Hoodi keys only.
- Bring design decisions (items 4 and 7, and P1–P4 if still open) to me before building on them.
- Native code: Linux only, Zig 0.16.0, the checks in `AGENTS.md`. TypeScript: `pnpm lint`,
  `pnpm check-types`, `pnpm test:unit`.
- Use a cheaper subagent to run long builds, tests and hardware jobs and parse logs.
- Do not commit or push. Leave changes in the working tree.

## Deliverables

- Host launcher, on-prem `KeyRelease` adapter, guest image target and measurement tool, with tests.
- `specs/remote-signer/05e-tee-sev-snp.md`: design, baseline and deviations, trust per capability,
  decisions. Terse, tables, interfaces, buildable by a model.
- `specs/research/sev-snp-bare-metal-results.md`: method, host configuration, measurements, negative-test
  results, limits. Summaries only, no raw captures.
- An operator procedure: host requirements, launch, verify, release keys, upgrade.
- Entries in the root `TODO.md`, which is the only task tracker.

## Report back

What ran on hardware, measurements and whether they reproduce, the decisions taken and those still open,
what remains before this can be called a release, and cost incurred.
