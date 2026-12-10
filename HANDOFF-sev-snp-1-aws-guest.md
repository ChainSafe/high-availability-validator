# Handoff: SEV-SNP step 1 — guest half on AWS EC2

Paste everything below the line into a fresh session in this repository.

---

Build AMD SEV-SNP support for the remote signer on AWS EC2 SEV-SNP instances. This is step 1 of 2. It
delivers the in-guest code (evidence, verifier, platform) that every SEV-SNP target shares, and it makes
EC2 SEV-SNP a supported platform in its own right. Step 2 (`HANDOFF-sev-snp-2-bare-metal.md`) builds the
host half on rented bare metal and depends on the code from this step.

## Why

We have publicly committed (`specs/proposals/lido-lego-rfp-12209.md`) to these SEV-SNP releases:

| Target | Date |
| --- | --- |
| Azure confidential containers | December 2026 |
| AWS EC2 with SEV-SNP | January 2027 |
| Bare metal, on-prem | January 2027 |

Only AWS Nitro Enclaves is built today. All three targets share the evidence and verifier code, so that
code comes first. AWS is the cloud we can reach quickly, and an EC2 SEV-SNP instance gives a real SNP
guest with a real AMD-signed report. It does not give us control of the hypervisor.

## Goal

Inside an SEV-SNP guest, the signer can produce attestation evidence that binds a public key and a nonce,
and an offline verifier of ours accepts that evidence against AMD's certificate chain and rejects every
tampered variant. The full signer runs and signs in the guest end to end. Then: a key-release design for
EC2 SEV-SNP that I have approved, built and shown on hardware.

## Read first

- `AGENTS.md` (Zig and native binding rules, Docker rules, task tracking).
- `specs/research/tee-platform-survey.md`: SEV-SNP rows, open item O3.
- `specs/research/tee-platform-boundary.md`: capability table, Findings 4, 5, 7, the draft `Platform` /
  `PlatformHost` shape, and open decisions P1–P4.
- `specs/remote-signer/05-tee.md` and `05a-tee-aws.md`: the current `TeePlatform` interface and how Nitro
  implements it.
- Code: `packages/remote-signer/src/platform/` (`interface.ts`, `none.ts`, `nitro.ts`),
  `packages/remote-signer/test/probe/`, `packages-zig/` (vsock, nsm) and `bindings/` (the NAPI addon).
- `enclave/kernel/HARDWARE-VALIDATION.md` and `specs/research/nitro-kernel-hardware-results.md`: how the
  Nitro hardware probe was run and recorded. Follow the same discipline.
- `infrastructure/aws/`: existing Terraform and the logging wrapper.

## Known facts about EC2 SEV-SNP (AWS docs, read 2026-12-04; re-check before relying on them)

- Instance types: m6a.large–8xlarge, c6a.large–16xlarge, r6a.large–4xlarge. No `.metal` types.
- Shared tenancy only in Ohio (us-east-2) and Ireland, 10% surcharge. Dedicated Hosts in any commercial
  region, no surcharge, host configuration can take up to 2 hours.
- Enabled only at launch. AMI must boot UEFI. Supported guests: AL2023, RHEL 9.3, SLES 15 SP4, Ubuntu 23.04+.
- Report is signed with VLEK on shared tenancy and VCEK on Dedicated Hosts. Processor model is Milan.
- AWS documents `snpguest` (github.com/virtee/snpguest) for requesting and verifying reports.
- The measurement is "a cryptographic hash of the initial guest memory contents and initial vCPU state".
  AWS's OVMF then runs the bootloader from the AMI. The docs do not say whether the measurement is
  reproducible, or whether a customer can supply firmware, an ID block, host data or a guest policy.
- No AWS KMS integration with SNP reports. Nitro Enclaves and hibernation are unsupported on these instances.

Docs: https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/sev-snp.html and `snp-attestation.html`,
`snp-work-launch.html` beside it.

## Work

1. **Evidence acquisition.** Node cannot issue the ioctl. Decide between a Zig module plus NAPI binding
   (as done for NSM) and configfs-tsm; state the reason. Validate every JavaScript-controlled length at the
   boundary.
2. **Binding.** SNP gives 64 bytes of report data. Define how the public key and nonce are bound into it
   (boundary Finding 5). The platform owns the binding; callers pass key and nonce.
3. **Verifier.** Parse the report, verify its signature and the certificate chain to AMD's root for both
   VLEK and VCEK, and check policy fields (debug off, TCB version, measurement, report data). It must run
   offline from saved evidence and certificates. Baseline is AMD's own specification and the `virtee`
   reference tools: read those first and document any deviation.
4. **Platform.** An `sev-snp` platform: native sockets as in `none`, evidence from step 1. Do not finalise
   the `Platform` / `PlatformHost` interface on your own; P1–P4 are undecided. Propose answers and bring
   them back.
5. **Probe.** A diagnostic probe like the Nitro one: evidence, entropy source, clock source and counter
   behaviour, memory, a signing smoke test.
6. **Hardware run.** One m6a in us-east-2 with SEV-SNP enabled. Capture real evidence and commit only
   summaries, as the Nitro results do. Then run the full signer in the guest against a devnet or Hoodi.
7. **Close O3 first among the hardware tasks; key release depends on it.** Run `sev-snp-measure` (or equivalent) and record whether AWS's launch measurement can be
   reproduced and what it covers. Also record whether a guest-derived key (`MSG_KEY_REQ`) is available and
   what it is bound to; step 2 needs this for sealing.
8. **Key release on EC2 SEV-SNP.** AWS KMS does not accept an SNP report, and the launch measurement may
   cover only AWS's firmware. Work out how validator keys are released only to our signer image on this
   platform. Use the O3 result: what the measurement covers, whether it reproduces, and what else can bind
   our image (vTPM, measured boot, a derived key). Bring me the options with their trust assumptions and a
   recommendation before building. Keep the evidence and verifier code free of AWS specifics so Azure
   confidential containers and bare metal reuse it unchanged.

## Rules

- Every claim about SNP, AWS or AMD behaviour needs a primary source cited in the write-up. Nothing from
  memory. Mark what you could not confirm as unverified.
- AWS resources cost money and are outward-facing. Show me the Terraform plan and the expected cost and
  wait for approval before creating anything. Tear everything down afterwards and confirm it is gone.
- Native code: Linux only, Zig 0.16.0; run `pnpm lint:zig`, the `zig build test:*` targets,
  `pnpm lint:native` and `pnpm test:native`. TypeScript: `pnpm lint`, `pnpm check-types`, `pnpm test:unit`.
- Use a cheaper subagent to run long test or hardware jobs and parse logs; keep the main session for fixes.
- Do not commit or push. Leave changes in the working tree.
- Do not build a key-release path before I approve its design. Bare-metal key release belongs to step 2.

## Deliverables

- Evidence module, binding, verifier, `sev-snp` platform and probe, with unit tests using recorded real
  evidence plus tampered variants (wrong measurement, wrong report data, debug policy, broken chain, wrong
  key type).
- `specs/research/sev-snp-aws-results.md`: method, results, O3 answer, derived-key finding, limits.
  Terse, tables over prose.
- Spec updates where the design changed (`05-tee.md`, boundary research), and entries in the root
  `TODO.md`, which is the only task tracker.

## Report back

What works on hardware, what is unverified, your proposed answers to P1–P4, the O3 and derived-key
findings, the key-release options and recommendation, cost incurred, and anything step 2 or the Azure
work must know.
