# Image Measurement and Reproducible Build

Research for the remote signer. Key release (04) gives the bundle key only to a signer whose attested measurement matches a policy. This document answers, per platform: what is measured, how the value is computed and predicted offline, how our Node image is built bit-for-bit reproducibly, and how the policy is bound, upgraded and revoked.

Checked 2026-11-18. Every claim cites a source in [Sources](#sources) (`[S#]`), or a local test (`[T#]`). **Unverified** = not confirmed from a primary source this session; each has an entry in [Open items](#open-items).

## Summary

| Platform | What our code is measured into | Computed offline from | Policy field that pins it | Who enforces | Firm? |
| --- | --- | --- | --- | --- | --- |
| AWS Nitro Enclaves | PCR0 = kernel + cmdline + all ramdisks. PCR1 = kernel + cmdline + first ramdisk. PCR2 = remaining ramdisks (our app). | The EIF file alone (`describe-eif`), or the three inputs | `kms:RecipientAttestation:ImageSha384` (= PCR0), `kms:RecipientAttestation:PCR<n>` | AWS KMS | Yes |
| GCP Confidential Space | Container image digest (plus args, env, restart policy as separate claims) | OCI image manifest digest | Workload identity pool attribute condition / `attribute.image_digest` principal | Google Cloud Attestation + IAM | Yes |
| Azure confidential containers (ACI) | SHA-256 of the CCE policy → SNP `HOST_DATA`. Policy lists each layer's dm-verity root hash, command, env rules. | `az confcom acipolicygen` on the image + deployment template | `x-ms-sevsnpvm-hostdata` in the Key Vault release policy | Azure Attestation + Key Vault Premium / Managed HSM | Yes |
| GCP / Azure confidential VM (no container product) | SNP / TDX launch measurement covers the provider's firmware only. Our OS and app appear only in vTPM PCRs. | Not from our image alone | No first-party field pins our image | — | Not usable as is |
| Bare metal AMD SEV-SNP | Launch digest: firmware pages, hashes of kernel / initrd / cmdline (direct boot), vCPU state | `sev-snp-measure` | Key broker reference value for `MEASUREMENT` | Self-hosted key broker | Yes (mechanism). Broker is ours to run. |
| Bare metal Intel TDX | MRTD: firmware. RTMR[0..2]: firmware config, boot chain | Firmware binary + event log replay | Key broker reference values for MRTD + RTMRs | Self-hosted key broker | Mapping verified; per-stack event set unverified |

Three results that drive the design:

1. On Nitro the measurement is a pure function of three byte strings (kernel, cmdline, ramdisks). The EIF metadata (build time, Docker info) is **not** measured. Reproducing PCRs = reproducing the ramdisk bytes.
2. On GCP Confidential Space and Azure ACI the measured unit is the **OCI image** (manifest digest; per-layer dm-verity hashes). One reproducible OCI image serves both.
3. Therefore: one reproducible root filesystem → (a) OCI image for GCP / Azure, (b) EIF for Nitro, (c) initrd for bare metal.

## 1. AWS Nitro Enclaves

### What is measured

| PCR | AWS definition [S1] | Exact input (source code) [S5] |
| --- | --- | --- |
| 0 | "A contiguous measure of the contents of the image file, without the section data." | kernel ‖ cmdline ‖ ramdisk[0] ‖ ramdisk[1] ‖ … |
| 1 | "A contiguous measurement of the kernel and boot ramfs data." | kernel ‖ cmdline ‖ ramdisk[0] |
| 2 | "A contiguous, in-order measurement of the user applications, without the boot ramfs." | ramdisk[1] ‖ … |
| 3 | IAM role of the parent instance | role ARN |
| 4 | Instance ID of the parent instance | instance ID |
| 8 | EIF signing certificate | DER certificate. Present only for a signed EIF. |

Formula for the image PCRs [S5 `eif_hasher.rs`, `utils/mod.rs`]. PCR3 and PCR4 extend with the raw string, no inner hash, per AWS's example [S1]:

```
PCR0, PCR1, PCR2, PCR8 = SHA384( 0x00 * 48  ‖  SHA384(input) )
PCR3, PCR4             = SHA384( 0x00 * 48  ‖  input )
```

Facts from the source [S5] [S6]:

- `nitro-cli build-enclave` produces exactly two ramdisks: ramdisk[0] = `init` + `nsm.ko` (AWS blobs); ramdisk[1] = the Docker image root filesystem under `rootfs/`, plus `cmd` and `env` files taken from the image config. So the image `CMD` / `ENTRYPOINT` and `ENV` are inside PCR2.
- Kernel = `blobs/<arch>/bzImage` shipped with nitro-cli (config header: Linux 4.14.256 amzn2). cmdline = `blobs/<arch>/cmdline`.
- The EIF metadata section (`BuildTime`, Docker `inspect` output, tool versions) is written to the file but is not fed to any hasher. It is "not attested" [S8]. The EIF file hash changes with build time; the PCRs do not.
- No domain separation between sections: bytes can move between adjacent sections without changing PCR0. Trail of Bits recommends "checking PCR-1 and PCR-2 in addition to PCR-0" [S8].
- PCR8 = same formula over the DER signing certificate. The signature section holds a COSE_Sign1 over PCR0 [S6 `docs/image_signing.md`]. An EIF whose certificate has expired does not start (`E36`, `E39`, `E11`) [S1].
- Debug: "Enclaves launched using the `--debug-mode` or `--attach-console` options generate attestation documents with PCR values made up entirely of zeroes." [S1]

Not measured: the parent instance, the forwarder, launch flags sent after boot, vsock traffic, CPU count and memory size.

### Attestation document

CBOR, COSE_Sign1, ES384, signed by the Nitro Attestation PKI. Fields: `module_id`, `timestamp` (ms), `digest` = `"SHA384"`, `pcrs` (map of locked PCRs), `certificate`, `cabundle`, optional `public_key`, `user_data`, `nonce` (each ≤ 1024 bytes). Root certificate fingerprint `64:1A:03:21:…:79:BB:5B`, 30-year lifetime; CRL checking must be disabled [S2].

### Policy binding (AWS KMS)

| Condition key | Matches | Source |
| --- | --- | --- |
| `kms:RecipientAttestation:ImageSha384` | "corresponds to PCR0 in the attestation document" | [S3] |
| `kms:RecipientAttestation:PCR<n>` | PCR n. Value: lower-case hex. Use `StringEqualsIgnoreCase`. | [S3] |
| `kms:RecipientAttestation:PCR8:ServiceName` | AWS-service-signed EIFs only (`ecs`, `eks`). Not for us. | [S3] |

- Operations: `Decrypt`, `DeriveSharedSecret`, `GenerateDataKey`, `GenerateDataKeyPair`, `GenerateRandom` [S3].
- "If the request does not include a valid attestation document … permission is denied because this condition is not satisfied." [S3]
- The default key policy lets the account delegate `kms:Decrypt` through IAM. AWS recommends restricting it [S4]. 04's rule "No other principal may have `kms:Decrypt`" stands.
- Several values for one condition key are OR; several keys are AND [S9].

Recommended condition set:

| Key | Value | Why |
| --- | --- | --- |
| `ImageSha384` | PCR0 of the release | Whole image |
| `PCR1` | PCR1 of the release | Fixes the kernel / boot ramdisk boundary [S8] |
| `PCR2` | PCR2 of the release | Fixes the application ramdisk |
| `PCR3` | hash of the instance role ARN | Optional. Binds to the deployment account role [S1]. |

PCR8 is not recommended as the only condition: it authorises every image the signing key ever signs, which replaces "this code" with "whoever holds the signing key". Use it only in addition, never instead.

### What breaks determinism

| Source of difference | Effect on PCRs | Fix |
| --- | --- | --- |
| EIF `BuildTime`, Docker metadata | None (not measured) [S5] [S8] | `eif_build --build-time` if file-hash equality is also wanted [S5] |
| Docker image built twice (layer file mtimes, `created`, unpinned `apt-get`, unpinned base tag) | PCR0, PCR2 | Section 5 |
| nitro-cli version (ships kernel, `init`, `nsm.ko`, `linuxkit` binaries) | PCR0, PCR1 | Pin the blob hashes; do not depend on the installed nitro-cli |
| `linuxkit` ramdisk packing of a fixed image | **Unverified** (O1) | Avoid: build the cpio ourselves (below) |
| AWS blobs are not source-reproducible: prebuilt `init` and NSM driver hashes do not match their source builds [S8] | None (fixed bytes) | Accept as pinned binaries, or build from source [S7] |

### Deterministic EIF builders in use

| Builder | How | Verified this session | Fit for us |
| --- | --- | --- | --- |
| `eif_build` (AWS, in `aws-nitro-enclaves-image-format` 0.8.1) | CLI: `--kernel`, `--kernel_config`, `--cmdline`, `--ramdisk` (repeatable), `--build-time`, `--output`. No Docker, no linuxkit. | Source read [S5] | Core tool. Use directly. |
| monzo/aws-nitro-util | Nix flake around `eif_build`. Ramdisk: `find … \| sort -z \| cpio -o -H newc -R +0:+0 --reproducible --null \| gzip -n`. Fixed `--build-time 1970-01-01`. Uses AWS blobs or own kernel. README: "building the same EIF will result in the same SHA256". | Source read [S7]; not run (no Nix here) | The cpio recipe is the part to copy. nixpkgs has Node 24.22.x, Zig 0.16.0, pnpm 11.27.0 [S24]. |
| StageX + `eif_build` (Turnkey QuorumOS) | Full-source-bootstrapped, deterministic OCI packages; kernel built from kernel.org with a Nitro config; `make pcrs` prints PCR0–2. Users listed by StageX include Turnkey, Mysten Labs, BitGo. | README + package index read [S10] [S11]; not run | StageX `2026.11.0` has `nodejs` 26.8.1 only, no Zig, no pnpm. Does not fit our Node `^24.22.1` pin today. |
| Evervault CLI | Dockerfile rewrite + BuildKit with `SOURCE_DATE_EPOCH`; warns when Docker is too old for reproducible builds | Source read [S12] | Confirms BuildKit route is used in production tooling |
| BuildKit `SOURCE_DATE_EPOCH` + `rewrite-timestamp=true` | Section 5 | Docs read [S13]; not run (O2) | Use for the OCI image |
| kaniko `--reproducible` | Strips timestamps | Repo is archived (last push 2025-06-03) [S14] | Do not adopt |
| Bazel `rules_oci` | — | Not researched | — |

## 2. GCP

### Confidential Space

The measured unit is the workload container image. Google's launcher records container facts in an event log extended into vTPM PCR 13 (`CosEventPCR = 13`; events: image reference, image digest, image ID, restart policy, args, env, overrides) [S16]. Google Cloud Attestation verifies it and issues an OIDC token [S15].

Token claims that matter [S15]:

| Claim | Meaning | Pin it? |
| --- | --- | --- |
| `swname` | `CONFIDENTIAL_SPACE` or `GCE` | Yes: `CONFIDENTIAL_SPACE` |
| `submods.confidential_space.support_attributes` | `LATEST` (~1 month), `STABLE` (~6 months), `USABLE` (deprecated), `EXPERIMENTAL` | Yes: contains `STABLE` |
| `dbgstat` | `disabled-since-boot` (production image) or `enabled` (debug image: SSH, operator root) | Yes: `disabled-since-boot` |
| `hwmodel` | `GCP_AMD_SEV`, `GCP_AMD_SEV_ES`, `GCP_SHIELDED_VM`, `GCP_INTEL_TDX` | Yes: exclude `GCP_SHIELDED_VM` |
| `submods.container.image_digest` | "The image digest of the workload container." | **Yes. This is our measurement.** |
| `submods.container.image_reference` | Where the image was pulled from. Set by the operator's `tee-image-reference`. | No (tag is mutable) |
| `submods.container.args`, `env`, `cmd_override`, `env_override` | Full argv; env explicitly passed; overrides | See launch policy |
| `submods.container.image_signatures` | Signing key fingerprints, signature, algorithm | No (same objection as PCR8) |
| `secboot` | Always `true` | — |

Launch policy = `LABEL`s in the image, so they are covered by the image digest [S17]:

| Label | Default | Our setting |
| --- | --- | --- |
| `tee.launch_policy.allow_cmd_override` | `false` | Decide (O3): our launch flags are untrusted by design (06), but `false` + env allowlist is tighter |
| `tee.launch_policy.allow_env_override` | none | Allowlist only the `LaunchConfig` variables |
| `tee.launch_policy.allow_capabilities`, `allow_cgroups`, `allow_mount_destinations` | `false` / none | Leave default |
| `tee.launch_policy.log_redirect`, `monitoring_memory_allow` | `debugonly` | Leave default |
| `tee.launch_policy.nonroot_container` | `unrestricted` | `nonrootonly` |

Policy binding [S18]: workload identity pool OIDC provider, issuer `https://confidentialcomputing.googleapis.com`, audience `https://sts.googleapis.com`.

```
attribute-mapping:   attribute.image_digest = assertion.submods.container.image_digest
attribute-condition: assertion.swname == 'CONFIDENTIAL_SPACE'
                     && 'STABLE' in assertion.submods.confidential_space.support_attributes
                     && assertion.dbgstat == 'disabled-since-boot'
KMS binding:         principalSet://…/workloadIdentityPools/<pool>/attribute.image_digest/sha256:<digest>
                     role roles/cloudkms.cryptoKeyDecrypter
```

Google's own warning: "Don't grant access based only on assertions that describe the VM instance." [S18]

Not measured by us / trusted instead: the Confidential Space OS image (Google-built, identified by `swname` / `swversion` / support attributes), Google's vTPM, Google Cloud Attestation. Whether container claims are also bound to hardware registers (TDX RTMR) rather than only the Google vTPM: **Unverified** (O4).

### Confidential VM without Confidential Space

- Hardware report (SEV-SNP, TDX) covers "Hardware and firmware environment"; the vTPM covers "Boot loader activity, kernel integrity" [S19].
- TDX: launch firmware → MRTD; rest of the boot chain → RTMRs [S19].
- Google signs a **launch endorsement** containing the expected firmware measurements; the report's measurement must be among them (`gcetcbendorsement`) [S20].
- Consequence: the hardware measurement identifies Google's firmware, not our image. Pinning our code needs vTPM PCR policy and our own verifier. No first-party key release does this. **Do not target plain Confidential VM; use Confidential Space.**

## 3. Azure

### Confidential containers on ACI

- TEE: Hyper-V isolated container group on AMD SEV-SNP [S21].
- A confidential computing enforcement (CCE) policy "prescribe[s] the components that are permitted to run within the container group, which the container runtime enforces" [S21].
- Policy is generated only by the `confcom` Azure CLI extension; hand-written policies are unsupported [S21].
- `az confcom acipolicygen` input: ARM template (or image list / pod YAML). Output: base64 Rego policy injected into the template. Per container: layers as **dm-verity root hashes** (not the Docker layer digests), command, environment rules, mounts. `--tar` computes from a `docker save` tarball, offline. `--debug-mode` adds shell exec; `--disable-stdio` removes stdio [S22].
- The CLI prints the SHA-256 of the policy; it equals the `HOST_DATA` field of the SNP report and "can be used in MAA or mHSM key release policies" [S22].
- A template parameter with no default becomes a `.*` env rule: any value accepted [S22]. Use this only for `LaunchConfig` variables.

Policy binding: Secure Key Release. Supported on Key Vault **Premium** and **Managed HSM** only [S23]. Release policy from Microsoft's ACI example [S25]:

```json
{"version": "1.0.0", "anyOf": [{"authority": "https://<maa-instance>.attest.azure.net", "allOf": [
  {"claim": "x-ms-attestation-type", "equals": "sevsnpvm"},
  {"claim": "x-ms-compliance-status", "equals": "azure-compliant-uvm"},
  {"claim": "x-ms-sevsnpvm-hostdata", "equals": "<sha256 of CCE policy>"}]}]}
```

- Grammar: `anyOf` of authorities, each `allOf` / `anyOf` of `{claim, equals}`; nesting allowed; only `equals` is implemented; a missing claim fails [S26].
- The key must be created `--exportable true` with `--policy`; `--immutable true` makes the release policy unchangeable [S23] [S27].
- The token must carry the TEE's RSA key in `x-ms-runtime.keys` [S26].
- Add `x-ms-sevsnpvm-is-debuggable` = `false` [S28].

Not measured by us / trusted instead: Microsoft's utility VM (kernel, guest agent), attested as `azure-compliant-uvm`; Azure Attestation.

### AKS confidential containers

Still a preview. A search result reported a retirement (Azure notice AZ502044, closed March 2026); the AKS overview page (dated 2026-09-17, re-read 2026-11-18) carries no retirement notice, so the retirement is **unconfirmed** [S29]. **Not a target** either way: preview only.

### Confidential VM

- Attestation report includes "Platform firmware measurements" and "OS measurements"; each VM has a vTPM [S30].
- Microsoft's SKR examples for confidential VMs pin only `x-ms-isolation-tee.x-ms-attestation-type` = `sevsnpvm` and `x-ms-isolation-tee.x-ms-compliance-status` = `azure-compliant-cvm`, optionally the VM ID [S25]. That proves "an Azure confidential VM", not "our image".
- vTPM PCR claims (`x-ms-azurevm-attested-pcr-values.pcrN`) are documented for Trusted Launch SKR; values are read "from a known-good attestation token", not computed offline [S25].
- **Do not target plain confidential VM; use ACI confidential containers.**

## 4. Bare metal

### AMD SEV-SNP

Launch digest algorithm (tool source [S31]): start `LD = 0^48`; for every launch page

```
LD = SHA384( LD ‖ SHA384(page) ‖ len=0x70 ‖ page_type ‖ is_imi ‖ vmpl perms ‖ gpa )
```

Inputs, in order [S31]:

| Input | Notes |
| --- | --- |
| OVMF firmware pages | Whole binary, page by page with its guest address |
| Metadata pages incl. hashes table | With direct boot (`-kernel -initrd -append`): SHA-256 of kernel, initrd, cmdline placed in a firmware page, so they are covered |
| VMSA of each vCPU | Depends on **vCPU count**, **vCPU model signature**, guest features (default `0x21` since Linux 6.6), VMM type (`QEMU`, `ec2`, `gce`) |

- Tool: `sev-snp-measure --mode snp --vcpus N --vcpu-type T --ovmf F --kernel K --initrd I --append C` [S31].
- Report fields to check besides `measurement`: `policy` (debug bit must be 0), `host_data`, `id_key_digest`, `author_key_digest`, `guest_svn`, TCB versions [S32].
- `policy` and `host_data` are separate report fields set at launch (`KVM_SEV_SNP_LAUNCH_START.policy`, `KVM_SEV_SNP_LAUNCH_FINISH.host_data[32]`, `id_block`, `id_auth`) [S33].
- ID block (`snp-create-id-block`): signs launch digest + family ID + image ID + version + guest SVN + policy with an ID key, optionally certified by an author key [S31]. Lets a broker pin "signed by our ID key" (PCR8 analogue; same objection). Firmware behaviour on mismatch: **Unverified** (O5; AMD ABI spec PDF not retrievable this session).
- IGVM: one file with all launch commands and "measurement information that the underlying platform will use to confirm that the file was loaded correctly"; supports SEV-SNP and TDX [S34]. Alternative to OVMF + direct boot.

### Intel TDX

- MRTD: "Measurements related to the guest initial configuration and firmware image". RTMRs: "initial state, kernel image, firmware image, command line options, initrd, ACPI tables" [S35].
- `KVM_TDX_INIT_MEM_REGION` with `KVM_TDX_MEASURE_MEMORY_REGION` extends the build-time measurement; `KVM_TDX_INIT_VM` takes host-supplied `mrconfigid`, `mrowner`, `mrownerconfig` (SHA-384 each; `HOST_DATA` analogue) [S36].
- Register mapping fixed by the UEFI specification [S37]:

| TPM PCR | TDX register | Usual content (TCG convention; not stated in the UEFI table, not verified this session) |
| --- | --- | --- |
| 0 | MRTD | Firmware code (launch-time, not extendable by firmware) |
| 1, 7 | RTMR[0] | Firmware configuration, Secure Boot state |
| 2–6 | RTMR[1] | Boot loader, kernel image (PE) |
| 8–15 | RTMR[2] | Boot loader / stub measurements (cmdline, initrd, UKI sections) |
| — | RTMR[3] | Not mapped; free for the OS / application |

- Which events a given firmware + boot path emits into each RTMR: obtain by replaying the event log on the target stack. **Unverified** for any concrete stack (O6).
- A TDREPORT is locally MAC'd; the SGX Quoting Enclave converts it to a remotely verifiable Quote [S35].

### Disk and boot integrity

- Preferred: the whole root filesystem is the initrd (as on Nitro). Then kernel + initrd + cmdline hashes are the complete measurement; no disk.
- With a disk: read-only image protected by dm-verity, root hash on the measured kernel cmdline. Not tested here.
- UKI: one PE with `.linux`, `.cmdline`, `.initrd`, …; `systemd-measure` pre-calculates TPM PCR 11 (marked experimental) [S38]. On TDX, PCR 11 maps to RTMR[2] [S37].

### Key brokers

- Confidential Containers **Trustee** (KBS + attestation service + RVPS). Reference values live in the Reference Value Provider Service; registered via `kbs-client` or `rvps-tool`; "the attestation policy specifies how reference values are compared to TCB claims" [S39]. Behaviour with no reference values set: **Unverified** (O7).
- 05 lists "self-hosted key broker" for bare metal. The broker becomes part of the trust base and needs its own HA and hardening. Out of scope until bare metal is a target.

## 5. Our build

### Inputs and their state

| Input | Today | Reproducible? | Action |
| --- | --- | --- | --- |
| JS dependencies | `pnpm-lock.yaml`, pnpm `11.0.0` pinned with sha512 in `packageManager` | Yes: `--frozen-lockfile` "fails to install if the lockfile is out of sync"; integrity mismatch is a hard error (`ERR_PNPM_TARBALL_INTEGRITY`) [S40] | `pnpm install --frozen-lockfile --ignore-scripts` + explicit `allowBuilds` |
| `@chainsafe/blst` 2.2.0 | Prebuilt per-platform optional packages (`linux-x64-gnu`, `linux-x64-musl`, …), each pinned by sha512 in the lockfile [T3] | Yes, as fixed binaries. Which one installs depends on build arch + libc. | Fix the build platform (`linux/amd64`, glibc). Not source-reproducible (O8). |
| TypeScript output | `tsc` 7.0.2 | Yes: two compilations of `packages/signer` gave identical trees (104 files) [T2]. Source maps embed relative source paths. | Fixed directory layout in the build container; consider no source maps in the image |
| Zig N-API addon (Nitro vsock / NSM) | Built: `@lodestar/native-nitro`, branch `feat/nitro-native` | **Only when stripped** [T1] [T4]: unstripped builds differ between runs (absolute paths in debug info). The addon sets `strip = true`; three `x86_64-linux-gnu` ReleaseSafe builds (two fresh caches, one other directory) gave one hash. | Zig tarball pinned by sha256 as lodestar does [S41]. Repeat the check on a Linux build host (O9). |
| Node binary | `^24.22.1` | Fixed bytes when the base image is pinned by digest. Reproducibility of official Node binaries from source: **Unverified** (O10). | `FROM node:24.x.y-…@sha256:<digest>` |
| Base image | lodestar: `node:24-slim` by tag [S41] | No | Pin by digest |
| OS packages | lodestar: `apt-get update && apt-get install` in the build stage [S41] | No (time-dependent) | None in the runtime stage. Build stage: no native compilation whose output is copied, so drift does not reach the image. |
| File mtimes, order, uid / gid in layers | Default BuildKit | No | `SOURCE_DATE_EPOCH` + `rewrite-timestamp=true` [S13] |
| `created`, history timestamps | Default | No | `SOURCE_DATE_EPOCH` [S13] |
| Git metadata (`write-git-data`), `COPY . .` | lodestar [S41] | Commit hash is deterministic; the working tree is not | `COPY` explicit paths from a clean checkout; `.dockerignore` |
| Provenance / SBOM attestations in the image index | BuildKit default adds them | Changes the index digest | `--provenance=false --sbom=false` (lodestar already does [S41]); attest separately |

BuildKit facts [S13]: `SOURCE_DATE_EPOCH` build arg supported since v0.11; sets image `created`, history, and annotation timestamps. `rewrite-timestamp=true` (since v0.13) applies it to file timestamps inside layers. Buildx ≥ 0.10 forwards the environment variable. Base images pin with `@sha256:` or a source policy file. `compatibility-version` pins digest-affecting exporter behaviour across BuildKit releases. Latest release: v0.35.0 (2026-11-11).

### What lodestar does today

`Dockerfile` + `.github/workflows/docker.yml` at `7923280c2e` [S41]: `node:24-slim` by tag, `apt-get` unpinned, Zig 0.16.0 tarball pinned by sha256, `pnpm install --frozen-lockfile`, `COPY . .`, no `SOURCE_DATE_EPOCH`, `--provenance=false --sbom=false`, then GitHub artifact attestations (`actions/attest`) for provenance and SBOM by image digest.

Gap: lodestar's image is **attested, not reproducible**. The signer needs reproducible. The difference is tooling flags and pinning, not a different toolchain, so the repo can still mirror lodestar's layout.

### Trusted code size

| Option | State | Verdict |
| --- | --- | --- |
| Runtime stage = Node binary + glibc + `pnpm deploy` output; no shell, no package manager | `pnpm deploy` copies one package with an isolated `node_modules`; pnpm before 12.2 needs `injectWorkspacePackages` or `--legacy` [S42] | Do this |
| Node single executable application | Stability 1.1 (active development); CommonJS only; native addons only via temp file + `process.dlopen` [S43] | No: we are ESM with native addons |
| Distroless / scratch base | Not researched | Later |

## 6. Process

### Rebuild versus signed provenance

| | Signed provenance (SLSA, Sigstore) | Independent rebuild |
| --- | --- | --- |
| Proves | Which workflow, repository and commit produced the artifact | Source at commit X produces exactly these bytes |
| Trust | The CI platform and its signing identity | The verifier's own machine |
| Limits | GitHub artifact attestations give SLSA v1.0 Build L2 (L3 with isolated reusable workflows) and are "not a guarantee that an artifact is secure" [S44]. SLSA leaves "whether reproducible builds are used" to each ecosystem [S45]. | Needs a deterministic build |

Rebuild is the stronger guarantee: a compromised CI runner can sign a backdoored image with valid provenance; it cannot make an honest rebuild produce the same digest. Do both: rebuild is the control, provenance is the audit trail.

### Release flow

```mermaid
flowchart LR
  TAG["Tag vX"] --> B1["CI build A"]
  TAG --> B2["CI build B (separate runner)"]
  B1 --> CMP{"OCI digest, PCR0-2, CCE hash equal?"}
  B2 --> CMP
  CMP -->|no| FAIL["Fail release"]
  CMP -->|yes| PUB["Publish image + EIF + measurements.json + provenance"]
  PUB --> OP["Operator: rebuild from tag, compare"]
  OP --> POL["Add measurement to key policy"]
  POL --> ROLL["Roll signers one at a time"]
  ROLL --> REV["Remove old measurement"]
```

- **Who publishes:** the release workflow writes `measurements.json` per release: OCI digest, PCR0 / PCR1 / PCR2, CCE policy hash per supported template, (later) SNP launch digest per vCPU count. Attached to the release and attested.
- **Who decides:** the operator. The operator owns the KMS key / pool / vault and is the only party that can edit the policy. They rebuild from the tag and compare before adding a value.
- **Rolling upgrade:** policy lists old and new measurement, then the old one is removed.

| Platform | Two versions at once | Revoke |
| --- | --- | --- |
| AWS KMS | Multiple values for one condition key are OR [S9]; or one statement per release (keeps PCR0/1/2 of a release together) | Remove the value from the key policy |
| GCP | One IAM binding per `attribute.image_digest` principal [S18] | Remove the binding |
| Azure | `anyOf` of `x-ms-sevsnpvm-hostdata` values [S26] | Update the release policy. Impossible if created `--immutable` [S27]: then a new key + re-wrapped bundle. |
| Bare metal | Several reference values in the broker [S39] | Remove the value |

- **Rollback protection:** an old, vulnerable image keeps its measurement forever. Removing it from the policy is the only defence; a running old signer already holds its keys until restarted. After revocation, restart every signer.
- **CI check:** every PR that touches the image build runs the build twice on separate runners and diffs OCI digest and PCRs.

## 7. Recommendation

### Pipeline (Nitro first)

| Step | Tool | Pin | Output |
| --- | --- | --- | --- |
| 1. Build stage | BuildKit ≥ 0.13 (current v0.35.0), `linux/amd64` | Base `node:24.x.y-slim@sha256:…`; Zig tarball sha256; `SOURCE_DATE_EPOCH` = commit time | `pnpm install --frozen-lockfile`, `pnpm build`, Zig addon with `-fstrip`, `pnpm deploy --prod` |
| 2. Runtime image | Same build; `--output type=oci,rewrite-timestamp=true`; `--provenance=false --sbom=false` | Same base digest; only `COPY --from` | OCI image → **digest D** (GCP, Azure) |
| 3. Root filesystem | Unpack the OCI image | — | Directory tree |
| 4. Ramdisk | `find \| sort -z \| cpio -o -H newc -R +0:+0 --reproducible --null \| gzip -n` (monzo recipe [S7]) | `cpio`, `gzip` from the pinned build image | `app.cpio.gz` |
| 5. EIF | `eif_build` 0.8.1 [S5] with kernel, `init`, `nsm.ko`, cmdline taken from nitro-cli `v1.5.3` blobs, each checked by sha256; `--build-time` fixed | Blob hashes in the repo | `signer.eif` + **PCR0, PCR1, PCR2** |
| 6. Azure | `az confcom acipolicygen --tar` on the image from step 2 | `confcom` version | **CCE policy hash** |
| 7. Verify | Run 1–6 twice on separate runners; diff | — | `measurements.json` |

Why not `nitro-cli build-enclave`: it needs a Docker daemon and AWS's `linuxkit` binary, whose packing we have not verified to be deterministic, and it ties PCR1 to whatever nitro-cli is installed. `eif_build` takes the same kernel and blobs as explicit, hash-checked inputs.

Note on step 5: with our own ramdisk the `init` contract (where `rootfs/`, `cmd`, `env` live) must match what AWS's `init` expects [S6 `ramfs_config.rs`]. monzo's flake encodes it [S7].

Fallback if step 2 proves unstable: build the root filesystem with Nix (`monzo/aws-nitro-util`); nixpkgs carries the needed Node, Zig and pnpm versions [S24].

### Measurement → policy

| Platform | Published value | Policy field | Also require |
| --- | --- | --- | --- |
| Nitro | PCR0, PCR1, PCR2 | `kms:RecipientAttestation:ImageSha384`, `:PCR1`, `:PCR2` | Optional `:PCR3`. No other `kms:Decrypt` principal. |
| GCP Confidential Space | OCI digest D | `attribute.image_digest` principal on the KMS key | `swname`, `STABLE`, `dbgstat`, `hwmodel` conditions; launch-policy labels in the image |
| Azure ACI | SHA-256 of CCE policy (derived from D + template) | `x-ms-sevsnpvm-hostdata` | `x-ms-attestation-type`, `x-ms-compliance-status`, `x-ms-sevsnpvm-is-debuggable` |
| Bare metal SNP | Launch digest per (firmware, vCPU count, vCPU model) | Broker reference value | `policy` debug bit 0, TCB minimums |
| Bare metal TDX | MRTD + RTMR[0..2] | Broker reference values | TD debug attribute off (field not verified this session) |

### Changes this implies for the specs

- 04 `aws-kms-nitro` key policy: add `PCR1`, `PCR2` next to `ImageSha384`; state the two-value form for upgrades.
- 05 "Later" table: GCP Confidential Space key release pins `image_digest`; Azure pins `hostdata` (CCE policy hash). Plain confidential VMs on both clouds are not targets.
- 06: on GCP and Azure the container command is fixed by the measured image / policy, so `LaunchConfig` arrives as allowlisted environment variables, not argv.
- New spec for the image build and release flow (sections 5–7).

## Open items

| # | Item | How to close |
| --- | --- | --- |
| O1 | Is `linuxkit` ramdisk output deterministic for a fixed Docker image? | Only matters if `nitro-cli build-enclave` is used. Run it twice on Linux. |
| O2 | BuildKit double build of our real image gives one digest (Docker daemon was not running here; no build was executed) | CI job, section 6 |
| O3 | Confidential Space: `allow_cmd_override` true or false; exact env allowlist | Decide with 06 `LaunchConfig` |
| O4 | Confidential Space on TDX: are container claims bound to hardware RTMRs or only to Google's vTPM? | Answered in [05b](../remote-signer/05b-tee-gcp.md): on TDX the launcher extends container events into RTMR[3]; on SEV the only root is Google's vTPM |
| O5 | SNP firmware behaviour when the ID block digest ≠ launch digest; exact `PAGE_INFO` layout from the AMD ABI spec (56860) | Read the AMD PDF |
| O6 | TDX: exact events per RTMR for the chosen firmware + boot path | Replay an event log on hardware |
| O7 | Trustee behaviour with no reference values; policy language | Trustee source |
| O8 | `@chainsafe/blst` prebuilt binaries: reproducible from source? | Rebuild the napi package from its tag, compare |
| O9 | Zig addon: reproducible when cross-compiled from macOS [T4]. Not yet checked when built on Linux, or between Zig installs. | Build twice in the release CI job and diff |
| O10 | Official Node binaries / Docker image: reproducible from source? | Node build docs; otherwise accept as pinned binaries |
| O11 | End-to-end check on hardware: PCRs from `eif_build` equal PCRs in a real attestation document; `HOST_DATA` equals the `confcom` hash; token `image_digest` equals D | Deploy once per platform |
| O12 | AKS confidential containers retirement: confirmed via search result only, not the Azure notice itself | Read notice AZ502044 |
| O13 | AWS kernel blob is Linux 4.14.256. Keep, or build our own kernel (changes PCR0 / PCR1 only)? | Answered 2026-11-22: own kernel ([05a](../remote-signer/05a-tee-aws.md) Kernel). Step 5 of §7 then takes our kernel, not the nitro-cli blob. |
| O14 | Bazel `rules_oci`, distroless bases | Research if BuildKit route fails |

## Local tests

| # | Test | Result |
| --- | --- | --- |
| T1 | Zig 0.16.0 (host macOS arm64), `zig build-lib -dynamic -target x86_64-linux-gnu`, small library using `std`. (a) two directories, fresh caches; (b) same directory, wiped caches; (c) `-fstrip`, two directories; (d) `-fstrip` ReleaseFast, 3 runs. | (a) differ, (b) differ (63 bytes), (c) identical, (d) identical 3/3 |
| T2 | `tsc` 7.0.2 `-p packages/signer/tsconfig.build.json` twice into separate output directories | Identical (104 files, same tree hash) |
| T3 | `pnpm-lock.yaml` inspection for `@chainsafe/blst` | Per-platform packages with sha512 integrity; only the host platform's package is installed |
| T4 | The real addon (`feat/nitro-native` @ `64361f5`), `zig build build-lib:bindings -Dtarget=x86_64-linux-gnu -Doptimize=ReleaseSafe -Dcpu=baseline`, host macOS arm64. Unstripped: 2 builds, fresh caches. Stripped: 2 builds with fresh caches + 1 from a copy in another directory. | Unstripped differ. Stripped identical 3/3. |
| — | OCI image double build | Not run: Docker daemon not running; Nix not installed |

## Sources

Fetched 2026-11-18.

| # | Source |
| --- | --- |
| S1 | AWS Nitro Enclaves User Guide, Cryptographic attestation — https://docs.aws.amazon.com/enclaves/latest/user/set-up-attestation.html |
| S2 | AWS, Verifying the root of trust — https://docs.aws.amazon.com/enclaves/latest/user/verify-root.html |
| S3 | AWS KMS, Condition keys for Nitro Enclaves and Nitro Sandboxes — https://docs.aws.amazon.com/kms/latest/developerguide/conditions-nitro-enclave.html |
| S4 | AWS KMS, Condition keys for attested platforms — https://docs.aws.amazon.com/kms/latest/developerguide/conditions-attestation.html ; Using attestation with KMS — https://docs.aws.amazon.com/enclaves/latest/user/kms.html |
| S5 | aws/aws-nitro-enclaves-image-format @ `9cd75255c148` (v0.8.1): `src/defs/eif_hasher.rs`, `src/utils/mod.rs`, `src/utils/identity.rs`, `eif_build/src/main.rs` |
| S6 | aws/aws-nitro-enclaves-cli @ `536dca352e13` (v1.5.3, 2026-11-10): `enclave_build/src/lib.rs`, `enclave_build/src/ramfs_config.rs`, `blobs/x86_64/`, `docs/image_signing.md`; `build-enclave` / `describe-eif` reference — https://docs.aws.amazon.com/enclaves/latest/user/cmd-nitro-build-enclave.html |
| S7 | monzo/aws-nitro-util @ `b529ed6299a4`: `README.md`, `flake.nix` |
| S8 | Trail of Bits, "A few notes on AWS Nitro Enclaves: Images and attestation" (2024-02-16) — https://blog.trailofbits.com/2024/02/16/a-few-notes-on-aws-nitro-enclaves-images-and-attestation/ |
| S9 | AWS IAM, Conditions with multiple context keys or values — https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-logic-multiple-context-keys-or-values.html |
| S10 | tkhq/qos `README.md` (main) — https://github.com/tkhq/qos |
| S11 | StageX — https://stagex.tools/ ; package index at codeberg.org/stagex/stagex (tag `2026.11.0`): `packages/core/nodejs`, `packages/user/eif_build`, `packages/user/linux` |
| S12 | evervault/evervault-cli @ `fb58d72d`: `crates/ev-enclave/src/docker/command.rs`, `build/mod.rs`; Enclaves docs — https://docs.evervault.com/primitives/enclaves |
| S13 | moby/buildkit `docs/build-repro.md` (master); release v0.35.0 |
| S14 | GoogleContainerTools/kaniko: repository metadata (`archived: true`), `README.md` `--reproducible` |
| S15 | GCP, Confidential Space attestation token claims — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/reference/token-claims ; images — …/docs/confidential-space-images ; overview — …/docs/confidential-space-overview |
| S16 | google/go-tpm-tools @ `582bf800`: `cel/cos_tlv.go` |
| S17 | GCP, Launch policies — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/reference/launch-policies ; Deploy workloads — …/docs/deploy-workloads |
| S18 | GCP, Create and grant access to confidential resources — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/create-grant-access-confidential-resources |
| S19 | GCP, Confidential VM attestation — https://docs.cloud.google.com/confidential-computing/confidential-vm/docs/attestation |
| S20 | GCP, Verify firmware — https://docs.cloud.google.com/confidential-computing/confidential-vm/docs/verify-firmware |
| S21 | Azure, Confidential containers on ACI — https://learn.microsoft.com/en-us/azure/container-instances/container-instances-confidential-overview |
| S22 | Azure/azure-cli-extensions `src/confcom/azext_confcom/README.md` (main) |
| S23 | Azure, Secure Key Release with AKV and ACC — https://learn.microsoft.com/en-us/azure/confidential-computing/concept-skr-attestation |
| S24 | NixOS/nixpkgs `nixos-26.05`, `nixos-unstable`: `pkgs/development/web/nodejs/v24.nix`, `compilers/zig`, `tools/pnpm` |
| S25 | Azure, SKR policy examples — https://learn.microsoft.com/en-us/azure/confidential-computing/skr-policy-examples |
| S26 | Azure Key Vault, secure key release policy grammar — https://learn.microsoft.com/en-us/azure/key-vault/keys/policy-grammar |
| S27 | Azure CLI, `az keyvault key` — https://learn.microsoft.com/en-us/cli/azure/keyvault/key ; key operations — https://learn.microsoft.com/en-us/azure/key-vault/keys/about-keys-details |
| S28 | Azure Attestation claim sets — https://learn.microsoft.com/en-us/azure/attestation/claim-sets |
| S29 | Azure, Confidential containers (preview) on AKS — https://learn.microsoft.com/en-us/azure/aks/confidential-containers-overview ; retirement notice AZ502044 (via web search) |
| S30 | Azure, Confidential VM overview — https://learn.microsoft.com/en-us/azure/confidential-computing/confidential-vm-overview |
| S31 | virtee/sev-snp-measure @ `8f2b337e38bc`: `README.md`, `sevsnpmeasure/gctx.py`, `guest.py`, `sev_hashes.py`, `id_block.py` |
| S32 | virtee/sev `src/firmware/guest/types/snp.rs` (main) |
| S33 | Linux kernel, KVM AMD memory encryption — https://docs.kernel.org/virt/kvm/x86/amd-memory-encryption.html |
| S34 | microsoft/igvm `README.md` (main) |
| S35 | Linux kernel, Intel TDX — https://docs.kernel.org/arch/x86/tdx.html |
| S36 | Linux kernel, KVM Intel TDX — https://docs.kernel.org/virt/kvm/x86/intel-tdx.html |
| S37 | UEFI Specification 2.10, §38 Confidential Computing, Table 38.1 — https://uefi.org/specs/UEFI/2.10/38_Confidential_Computing.html ; tianocore/edk2 @ `556dcfb466e9` `OvmfPkg/Tcg/TdTcg2Dxe/TdTcg2Dxe.c` |
| S38 | systemd-measure(1) — https://www.freedesktop.org/software/systemd/man/latest/systemd-measure.html |
| S39 | Confidential Containers, Reference values — https://confidentialcontainers.org/docs/attestation/reference-values/ |
| S40 | pnpm install — https://pnpm.io/cli/install |
| S41 | ChainSafe/lodestar @ `7923280c2e` (local read-only checkout): `Dockerfile`, `.github/workflows/docker.yml` |
| S42 | pnpm deploy — https://pnpm.io/cli/deploy |
| S43 | Node.js v24 Single executable applications — https://nodejs.org/docs/latest-v24.x/api/single-executable-applications.html |
| S44 | GitHub, Artifact attestations — https://docs.github.com/en/actions/concepts/security/artifact-attestations |
| S45 | SLSA v1.0 levels — https://slsa.dev/spec/v1.0/levels (page marked retired; v1.2 current) |
