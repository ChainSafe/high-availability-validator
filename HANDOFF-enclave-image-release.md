# Handoff: Nitro enclave image release pipeline

Written 2026-12-29. Continues a design session that stopped after topic 1 of 7.
Paste the "Prompt" section into a new session, or read it as the brief.

## Prompt

You are continuing a design review with Matt. Work on `main` (no feature branches).
Be terse. Verify every claim about Nitro, KMS and GitHub Actions against a primary
source before stating it; say "not verified" otherwise. Track follow-ups in the root
`TODO.md` (items 27, 28, 40, 48, 49 are the relevant ones).

### Scope

Productionize how the Nitro enclave image is built, published and measured.

Proposed shape to challenge:

- CI job A builds the kernel and publishes it to Docker Hub, pinned by semver version.
  **Superseded 2026-12-29:** GitHub release, pinned by committed SHA-256 (see "Decided").
- CI job B builds the application EIF from the versioned kernel image and publishes the
  EIF plus its measurements (PCR0–2, and whatever else is pinned). Local builds must give
  the same measurements, so anyone can build from source.
- Infra consumes the measurements to build the KMS key policy conditions. This may be a
  CLI operation rather than an infrastructure operation; open to discussion.

Work through these with Matt **one at a time**, each with options and a recommendation,
and wait for his decision before the next:

1. Reproducibility — **analysed, decision pending** (below).
2. Trust in CI: who can change a published measurement; how an operator verifies it
   independently (rebuild and compare, signed manifest, provenance attestation).
3. How measurements reach Terraform / the cloud platform: committed manifest file,
   release asset fetched by digest, or a CLI command (like `bundle create`) that emits
   the policy conditions. Who approves a measurement change.
4. Upgrades: two valid measurements during a rolling upgrade, retiring the old one,
   rollback. Never pin PCR8 alone (see the 04 spec edit in `TODO.md`).
5. arm64 and x86_64, kernel versus application cadence, release tagging.
6. Parent-side artifacts (forwarder, launcher): versioning and delivery alongside the EIF
   (TODO D-h).
7. Registry choice and credentials for CI.

Then: write the design into `specs/`, get Matt's sign-off, implement the workflows and
the manifest, and have Matt audit the result against the design.

### First, ask Matt these outstanding questions

1. **Dogfood minimum for reproducibility:** accept option B? (Options below.)
2. **Outside rebuild:** can he start Docker Desktop (arm64 rebuild on his Mac) and/or
   provide a Linux x86_64 machine, so a non-GitHub build can be compared with CI's PCRs?
3. **Kernel workflow failure (TODO 48):** fix it now, before the design work? Job A cannot
   publish a current kernel until the vsock patch applies. Rebase the patch, or drop it if
   upstream 6.12.y now carries the fix (not checked).
4. **Kernel artifacts of run 46382640677:** saved on 2026-12-29 (see "Saved kernel
   artifacts"). They exist only on Matt's machine. Keep them there, or publish them
   somewhere durable now (this is what job A is for)?

### Topic 1 findings (state as of 2026-12-16, re-check before relying on them)

Holds:

- Two clean builds per architecture on separate GitHub runners gave identical EIF hash
  and PCR0–2 (run 49249141455, 2026-12-14, commit `0e77fb5`; artifacts inspected).
- The kernel workflow rebuilds twice and compares with `diff -ru`.

Gaps:

| # | Gap | Evidence |
| --- | --- | --- |
| 1 | Kernel workflow fails since 2026-12-07; vsock patch `Hunk #12 FAILED` on the newest 6.12.y. Runs of 12-21 and 12-28 also failed; their logs were not read | Runs 47781122197, 49245631238, 50760619739, 52257163858 |
| 2 | A release's kernel is identified only by a CI run ID with 30-day artifacts | `.github/workflows/enclave-build.yml` "Fetch the kernel" |
| 3 | Kernel inputs float: each run resolves the newest 6.12.y, so a commit does not fix the kernel | `.github/workflows/nitro-kernel.yml` job `updates` |
| 4 | No build outside GitHub runners has been compared with CI. `docker export` adds `/.dockerenv` and `/dev` entries that are packed into PCR2; the kernel is qualified only on the same build architecture/toolchain | `enclave/build/README.md` "Not covered"; `enclave/kernel/README.md` |
| 5 | Both CI builds share one runner image, which updates weekly; a Docker change could move PCR2 for both at once (inference) | actions/runner-images README |
| 6 | Signer source changes (`packages/`) do not trigger the reproducibility check; only the weekly run does | `enclave-build.yml` path filter |
| 7 | Node and blst prebuilds are pinned by hash, not rebuilt | TODO 30 |

What a published measurement proves: EIF ↔ PCR0–2 always (anyone recomputes with
`nitro-cli describe-eif`). Source ↔ EIF only with an independent rebuild; otherwise it
rests on trusting CI and whoever can publish.

Options for the dogfood minimum:

| | Option | Leaves open |
| --- | --- | --- |
| A | Publish from CI as is; trust CI | Gaps 2–6 |
| **B (recommended)** | Kernel as a published, digest-addressed artifact; the two-runner compare gates the release; one rebuild outside GitHub runners per architecture compared with CI | Gap 7; other Docker versions |
| C | B plus removing `docker export` from the measured path and a Docker version matrix | Gap 7 |

If the outside rebuild fails on `/.dockerenv` or `/dev`, strip those entries in
`enclave/build/assemble.py` (a small slice of C).

Reference PCRs from run 49249141455 (kernel from run 46382640677):

| Arch | PCR0 | PCR1 | PCR2 |
| --- | --- | --- | --- |
| x86_64 | `6f3475a3…e1c3ed38` | `39fa7d44…20fcb985` | `1129005f…ac38fb47` |
| aarch64 | `e5d1d2e4…07aab29a` | `734c9c71…f83da3b5` | `1cf74415…fcc40d62` |

Full values: `gh run download 49249141455` (artifacts expire about 2027-01-13).

### Claims verified against primary sources

| Claim | Source |
| --- | --- |
| PCR0 image file, PCR1 kernel + boot ramfs, PCR2 application, PCR3 parent IAM role, PCR4 instance ID, PCR8 signing certificate | https://docs.aws.amazon.com/enclaves/latest/user/set-up-attestation.html |
| PCR0–2 "are exposed when the enclave image file (.eif) is built" | Same |
| Debug mode and `--attach-console`: all PCRs zero | Same |
| PCR8 only for signed EIFs | Same |
| Multiple values for one context key are OR; multiple keys/operators are AND (generic IAM rule) | https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-logic-multiple-context-keys-or-values.html |
| Attestation conditions apply to Decrypt, DeriveSharedSecret, GenerateDataKey, GenerateDataKeyPair, GenerateRandom | https://docs.aws.amazon.com/kms/latest/developerguide/conditions-attestation.html |
| `retention-days` overrides per artifact, capped by the repo/org limit | GitHub Actions artifact docs |
| Artifact attestations need `id-token: write`, `attestations: write`; verify with `gh attestation verify <file> -R <org>/<repo>` | GitHub artifact attestation docs |
| Hosted runner images are updated weekly | https://github.com/actions/runner-images |
| EIF metadata section holds `ImageName`, `ImageVersion`, `BuildTime` | https://github.com/aws/aws-nitro-enclaves-image-format |

### Claims still to verify (do not state as fact until checked)

| Claim | Needed for | Note |
| --- | --- | --- |
| Condition key names `kms:RecipientAttestation:ImageSha384` and `:PCR<n>`; `ImageSha384` equals PCR0 | 3, 4 | The KMS page did not render the key list; specs 04/05a and `kms-key-release/main.tf` already rely on it |
| The OR rule applies to the KMS attestation keys specifically | 4 | Only the generic IAM rule is verified |
| GitHub artifact attestations: SLSA Build L2 by default, L3 with reusable workflows; plan availability for private repos | 2 | Stated in `specs/research/image-measurement.md` [S44], not re-verified |
| `gh attestation verify` binds the workflow identity, not only repo and digest | 2 | Not stated on the page read |
| Default artifact retention (90 days) and deletion after expiry | 1, 5 | Not found on the pages read |
| Docker engine version on `ubuntu-24.04` runners changes between image versions | 1 | README does not say; check the image release notes |
| EIF metadata (name, version, build time) is outside PCR0–2 | 1, 5 | Repo README states it (`enclave/build/README.md`); upstream wording seen only in a summary |
| `eif_build` PCR coverage: PCR0 kernel + cmdline + all ramdisks, PCR1 kernel + cmdline + first ramdisk, PCR2 remaining ramdisks | 1 | Read `eif_build` / `aws-nitro-enclaves-image-format` source |
| BuildKit `--output type=tar` omits `/.dockerenv` and `/dev` entries | 1 (option C) | Untested idea; needs an experiment |
| GitHub release assets are kept indefinitely (no retention limit) | 7 | Kernel release decision depends on it |
| GitHub immutable releases: available for this repo, and prevents replacing or deleting assets | 2, 7 | Not checked |
| Registry for the EIF, if not a GitHub release: immutability of tags, CI credential model (OIDC or token) | 7 | Not researched |

### Decided 2026-12-29: kernel published as a GitHub release

Matt's decision, replacing "Docker Hub, pinned by semver" in the proposed shape for the
kernel. It settles the kernel half of topic 7; the EIF's own publication target is still open.

To do (design it into the spec, then implement):

- Job A publishes the kernel files per architecture as assets of a GitHub release:
  `bzImage` / `Image`, `<image>.config`, `cmdline`, `build-info.txt`, `sha256sums`,
  `build-inputs.json`. Created with the workflow's own token; no registry credentials.
- A release asset is a file at a URL, not content-addressed. The pin is a SHA-256:
  commit the expected kernel and `cmdline` hashes per architecture next to the release
  version; the EIF job downloads the assets and fails on a mismatch (as `ADD --checksum`
  does today). Replace the "Fetch the kernel" step that takes the newest CI run.
- Record those hashes in the published manifest (`assemble.py` already writes input hashes).
- Publish the matching source reference, patch, config and build recipe with the kernel
  (Linux is GPL-2.0; `enclave/kernel/README.md` "Updating and releasing").
- First version: the saved 6.12.119 build (run 46382640677) can be published as is. A
  current kernel needs the vsock patch fixed first (TODO 48).
- Still to decide: release tag naming for kernel versus application (topic 5), and who
  may create or edit a release (topic 2).

### Saved kernel artifacts

`enclave/kernel/out/run-46382640677/` — gitignored, **only on Matt's machine**, not in the
repo. GitHub's copy expired 2026-12-30. This is the kernel inside the reference PCRs above.
If the directory is missing, that kernel can only be rebuilt from the inputs below.

| Path | Content |
| --- | --- |
| `nitro-build-inputs/build-inputs.json` | The run's exact inputs. Same file is copied into each kernel directory |
| `nitro-kernel-amd64/first/`, `nitro-kernel-arm64/first/` | `bzImage` / `Image`, `<image>.config`, `cmdline`, `build-info.txt`, `sha256sums` |
| `nitro-kernel-*/second/` | The independent rebuild; identical to `first/` in that run |
| `nitro-kernel-*/boot.log` | QEMU boot test of both Node majors |

Recorded inputs: Linux 6.12.119 (`LINUX_SHA256` `143b2879…`), `SOURCE_DATE_EPOCH`
1795392000, `DEBIAN_IMAGE` `debian@sha256:8aa5a7bf…`, `DEBIAN_SNAPSHOT` `20261124T000000Z`,
repository commit `b863d591`, resolved 2026-11-30T08:33:03Z.

| File | SHA-256 |
| --- | --- |
| amd64 `bzImage` | `4d00cf339eee74c77de182ee2aa23156556efd564018c7f2bbce8e1cfdfb6a2e` |
| amd64 `cmdline` | `10e182738c73d88854c480aa22032474cfc9e82443d39ce92bf5fa1684fee68d` |
| arm64 `Image` | `6601ca4a1b258b7447ef713d31b6ee949b6b3ac86a056282f7bbab9402ee6210` |
| arm64 `cmdline` | `b2863fac918fe57e9083ef434e8ac09a01ab97673f3d14c0afc1c017758ceb44` |

The amd64 hashes equal the `inputs` in the x86_64 `manifest.json` of EIF run 49249141455
(checked). The arm64 manifest was not compared.

How to use them:

- Check integrity: `sha256sum -c sha256sums` inside each `first/`; `diff -r first second`.
- Outside rebuild of the EIF (question 2): follow `enclave/build/README.md` "Inputs and
  build" at commit `0e77fb533f04e54c48bade6fd1915fa1d16afd59`, with `--kernel` and
  `--cmdline` from `first/`, `--name remote-signer`, `--version` that commit hash,
  `--build-time 2026-12-10T08:10:46Z`. Compare `measurements.json` with the reference PCRs.
- Outside rebuild of the kernel: `python3 enclave/kernel/resolve-updates.py --apply
  <build-inputs.json>`, build as in `enclave/kernel/README.md`, compare with `sha256sums`.
  `build-info.txt` lists the compiler and every package version to explain a difference.
- Seed for job A: these are the first candidate contents of a versioned kernel image.

Observation, not analysed: `build-inputs.json` resolves `NODE26_IMAGE` to digest
`0042e17d…`, while the root `Dockerfile` pins `5df79989…` for the same tag. The EIF build
uses the `Dockerfile` pin; the kernel run tested the other digest.

### Read first

- `TODO.md` — "Decisions needed" (D-h, D-m), "Image build and release" (27, 28, 40, 48, 49),
  "Spec edits from the research"
- `enclave/build/README.md`, `enclave/build/assemble.py`, `enclave/kernel/README.md`
- `.github/workflows/enclave-build.yml`, `.github/workflows/nitro-kernel.yml`
- `specs/research/image-measurement.md` §6–7 (rebuild versus provenance, release flow)
- `specs/remote-signer/05a-tee-aws.md` "Key policy", "Locking the policy", "Operator flow"
- `specs/remote-signer/11-secrity-procedures.md` "Approving and deploying code" (who approves measurements)
- `infrastructure/aws/resources/kms-key-release/` (takes `measurements = {PCR0, PCR1, PCR2}`, one value each)
