# Enclave kernel

Checked-in baseline: Linux **6.12.119** for x86_64 and aarch64 Nitro guests, with
Node **26.13.1** preferred and **24.22.3** retained as the fallback. CI automatically
builds the latest maintained **6.12.y**, **26.x** and **24.x** releases. See the
[compatibility and maintenance research](../../specs/research/nitro-node-compatibility.md)
for the support matrix and ownership tradeoffs.

Local validation is recorded below. [Real Nitro probe qualification](../../specs/research/nitro-kernel-hardware-results.md)
now covers c6i, Graviton3 and Graviton4 with no deviations removed. x86_64 selects
`tsc`, which the 2026-12-01 [clock policy](../../specs/remote-signer/05d-nitro-kernel.md#clock-policy)
accepts; bounded-workload and production-signer gates remain.
Follow [the hardware procedure](HARDWARE-VALIDATION.md) for each release. These
outputs are kernel components, not a complete signer EIF.

## Inputs and changes from AWS

| Input                                 | Pin / validation                                                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Debian compiler image                 | Multiarchitecture manifest digest                                                                                  |
| Compiler and tools                    | Dated Debian and Debian Security snapshots                                                                         |
| Linux source                          | Tarball SHA-256 plus developer signature, verified before extraction                                               |
| Release-signing key                   | Reviewed [Greg Kroah-Hartman key](trusted-keys/README.md)                                                          |
| AWS configurations and command lines  | Bootstrap commit `f718dea60a9d` and individual SHA-256 hashes                                                      |
| vsock patch                           | Local [6.12 port](patches/0001-vsock-virtio-remove-reply-pushback.patch), with original source/hash and port notes |
| Node test runtimes                    | Official glibc images pinned by version and manifest digest                                                        |
| Local configuration and build scripts | Versioned in this directory; input hashes in `build-info.txt`                                                      |

The AWS CLI blobs are 4.14.256; its separate bootstrap source targets 6.6.79.
Our configuration starts with that bootstrap's microvm configs, then applies:

- Upstream NSM built in (`CONFIG_NSM=y`); modules disabled. **Omit `nsm.ko` from
  bootstrap ramdisk 0** when assembling the EIF. AWS init skips an absent module.
- AWS's vsock RX pushback fix, ported without removing newer fast-path, locking
  or packet-length checks. Patch application fails on rejected or fuzzy hunks.
- Kernel address randomization, hardened user copies and allocation initialization;
  restricted kernel logs; no kexec, `/dev/mem`, runtime BPF, user namespaces,
  debugfs or core dumps. `EXPERT` exposes the core-dump switch.
- The drivers AWS builds as modules and never ships (media, I2C, thermal) stay out.
- No hardware RNG driver but the NSM; kernel lockdown in confidentiality mode; panic
  on oops; further heap, stack and interface hardening.

Every difference from AWS's kernel is a numbered deviation with its reason, AWS
precedent and risk on Nitro in [05d](../../specs/remote-signer/05d-nitro-kernel.md).
The last group above has no AWS precedent and is one commit, to be reverted first if
a kernel fails to boot on Nitro.

- The AWS arm64 2 MiB `text_offset` adjustment, with header checks.

`required.config` checks the resolved configuration: the header layout, device
discovery, clock and console options AWS's loader and hypervisor were validated
against, bootstrap/Node interfaces, and hardening. A line prefixed `x86_64:` or
`aarch64:` applies to one architecture. Kernel timestamps, user, host and build number are fixed.
The build records its compiler and build architecture: reproducibility is qualified
**on the same build architecture/toolchain**, not asserted across different hosts.

## Build and test locally

Run from the repository root. Docker Desktop suffices; no AWS credentials or
privileged containers are needed. Runtime extraction copies files without executing target binaries. CI uses native
runners for each target.

```bash
docker build --platform linux/amd64 --output type=local,dest=enclave/kernel/out/x86_64 enclave/kernel
docker build --platform linux/arm64 --output type=local,dest=enclave/kernel/out/aarch64 enclave/kernel

docker build --platform linux/amd64 --target node-test -t nitro-node-test:amd64 enclave/kernel
docker build --platform linux/arm64 --target node-test -t nitro-node-test:arm64 enclave/kernel
```

The `node-test` target boots **the built guest kernel** in QEMU and runs both
Node runtimes with their own shared libraries, including Node 26's `libatomic`.
It checks NSM driver registration, AF_VSOCK, disabled modules, the mounts AWS init
dies without (shm, devpts, each cgroup v1 controller), random bytes,
OpenSSL signatures, asynchronous crypto, workers/64-bit atomics, WebAssembly,
file I/O, timers, and authenticated TLS over a Unix socket. Test-only certificates,
PID 1 and Node files never enter the kernel artifacts. A timeout or child-process
failure fails the build. `--target boot-test` runs the smaller kernel-only check.

QEMU has no Nitro NSM device, and the kernel has no other hardware RNG driver, so
the guest is seeded from the emulated CPU. The tests also check lockdown state,
virtio-mmio device discovery, and that no RNG but the NSM can be selected. This does
**not** test NSM entropy, attestation, real vsock traffic, AWS init, or the signer EIF.

If Docker Hub is unavailable, the official image mirror can be used with
`--build-arg NODE26_IMAGE=public.ecr.aws/docker/library/node:26.13.1-bookworm-slim@sha256:5df79989ed685e09f0a98019db4cebfb22fb9df1a53c0161664a011f7ff6b0f1`
and the corresponding `NODE24_IMAGE` argument. Keep the same verified digest.

| Artifact            | Content                                                                              |
| ------------------- | ------------------------------------------------------------------------------------ |
| `bzImage` / `Image` | Target kernel, including arm64 header adjustment                                     |
| `<image>.config`    | Final resolved configuration                                                         |
| `cmdline`           | AWS command line for the EIF builder                                                 |
| `build-info.txt`    | Source/config/patch/script hashes, compiler, package versions and build architecture |
| `sha256sums`        | Hashes of the four files above                                                       |

Read a successful test's full guest log with:

```bash
docker run --rm --entrypoint cat nitro-node-test:arm64 /tmp/boot-test/log
```

## Reproducibility

Use a clean build stage, not a second cache hit. Repeat for both targets:

```bash
docker build --platform linux/arm64 --output type=local,dest=enclave/kernel/out/first enclave/kernel
docker build --platform linux/arm64 --no-cache-filter build --output type=local,dest=enclave/kernel/out/second enclave/kernel
diff -ru enclave/kernel/out/first enclave/kernel/out/second
```

## Updating and releasing

The [workflow](../../.github/workflows/nitro-kernel.yml) resolves current upstream
releases and **builds them automatically** with this configuration and patch:

1. Select the newest maintained Linux **6.12.y** and supported Node **26.x / 24.x**
   releases, including minor and patch releases. Resolve each exact-version Node
   tag's current digest, so republished runtime-library fixes are included too.
2. Record one `build-inputs.json`: source/signature hashes, release timestamp,
   image digests, reviewed compiler pins and repository commit. Every build job
   applies this same manifest to its temporary checkout; subsequent registry or
   release-feed changes cannot change that run's inputs.
3. Verify the kernel developer signature and source version; apply the vsock
   patch without fuzz; assert configuration requirements. Boot both Node versions
   on both generated kernels, compare independent rebuilds, and retain artifacts,
   the manifest and boot logs for 30 days.

It runs weekly on Monday at 08:23 UTC from the default branch, manually on a
selected branch, and on PRs changing kernel build files or this workflow.
Documentation and signer-code changes alone do not trigger kernel builds. Weekly
and manual runs also test the signer and build enclave userspace on both Node
versions and architectures. The full native-addon suite and Nitro hardware
qualification remain separate release gates.

Missing metadata, an unpublished architecture, an ended support lifetime, a
signature failure or patch/configuration drift fails the run; it does not silently
build an older version. A new kernel series or Node major needs a reviewed change.
CI edits only its disposable checkout: it does not commit version bumps, publish
container images, assemble a complete EIF or deploy one. Hardware qualification
and measurement rollout follow before production; run manually for urgent fixes.
Archive the manifest, commit and artifacts with every release beyond CI retention.

To select current inputs locally, then build using the commands above:

```bash
python3 enclave/kernel/resolve-updates.py --output enclave/kernel/out/build-inputs.json
python3 enclave/kernel/resolve-updates.py --apply enclave/kernel/out/build-inputs.json --output enclave/kernel/out/build-inputs.json
```

The first command only records inputs; the second updates the two Dockerfiles'
version/hash arguments. To reproduce a CI run, use its saved manifest from a
checkout of the recorded commit; `--apply` needs no release-feed access. Omit
resolution to build the checked-in baseline. Resolution accepts `--mirror` for
the official AWS Public ECR mirror; it may lag Docker Hub, so CI uses Hub directly.

`python3 enclave/kernel/check-updates.py --images` remains a manual audit of
checked-in defaults, including compiler-image freshness. It reports stale pins
without changing them; it is no longer the workflow's update mechanism.

Review compiler-image and package-snapshot updates together. The compiler is not
shipped inside the EIF, but changes to it require rebuilding and comparing the
artifacts. Runtime-library updates are shipped and require replacement EIFs even
when the Node and kernel version numbers stay the same.

| Change                    | Update and review                                                                                                    |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Kernel point release      | Selected automatically; review patch applicability and resolved configuration before release                         |
| Kernel release signer/key | Verify identity/fingerprint and key status; review `trusted-keys/`                                                   |
| Compiler snapshot         | `DEBIAN_IMAGE`, `DEBIAN_SNAPSHOT`; paired distro/security archives; repeat reproducibility                           |
| Node or runtime libraries | Selected automatically within 26/24; signer and kernel tests share exact digests; qualify native addons and hardware |
| Zig dependencies          | `build.zig.zon` package hashes and root `Dockerfile` archive commits/checksums; the offline native build must pass   |
| Configuration             | `nitro.config`, corresponding invariants in `required.config`, boot and Nitro tests                                  |

Take whole stable patch releases. Rebuild immutable EIFs, qualify on Nitro, admit
new PCR sets, roll/restart enclaves, and revoke old measurements. A kernel change
changes PCR0/PCR1; a Node or userspace-library change changes PCR0/PCR2. Pinning
each run makes it auditable; automatic builds still require release rollout.
Publish the exact corresponding kernel source, patch, config and build recipe
with distributed kernel artifacts (upstream Linux is GPL-2.0).

## Validation record

2026-11-25, Docker Desktop on Apple Silicon; Linux arm64 build platform; the
checked-in defaults (Linux 6.12.119):

| Target guest | Node 26.13.1            | Node 24.22.3            | Independent rebuild             |
| ------------ | ----------------------- | ----------------------- | ------------------------------- |
| x86_64       | All guest probes passed | All guest probes passed | All five output files identical |
| aarch64      | All guest probes passed | All guest probes passed | All five output files identical |

Both report kernel `6.12.119` and glibc `2.36`. Source signature verification,
strict patch application and all configuration invariants passed.

Kernel hashes are not recorded here: they change with every configuration or
release change. Each CI run uploads `sha256sums` and the exact inputs with its
artifacts, and compares two clean builds.

These are local evidence, not Nitro qualification or a promise of identical
output from a different build-host architecture.

Signer validation on Linux arm64 after integrating `main`, with **each** pinned
Node version: TypeScript build/type checks, **1,119 unit tests** (four skips),
**55 end-to-end tests**, and **20 native-binding tests** (four vsock-device tests
skipped). Zig 0.16.0
vsock/NSM suites, addon build and Zig formatting passed; native-wrapper lint passed
on the macOS host. These addon/signer tests use Docker's kernel, separately from
the QEMU guest probes. No real NSM or vsock device was available.

The plain production signer image builds and runs its CLI. Both pinned Node
versions' enclave userspace images build and load the addon. Fresh builds download
checksum-pinned Zig dependency archives through
BuildKit, then compile the glibc-2.28-targeted addon offline against the existing
`build.zig.zon` content hashes. This avoids the observed `TlsInitializationFailed`
from Zig's downloader while retaining both integrity checks. The image build
checks that Node can load the addon.

The earlier local Amazon Linux 2023 parent-runtime check timed out downloading
metadata. The later hardware qualification successfully ran the exported Node
26.13.1 parent binary and addon on all three AL2023 hosts; see the linked hardware
results for exact AMIs, kernels, packages and diagnostics.

The root `Dockerfile` defaults to Node 26; `--build-arg NODE_IMAGE=...` selects
the pinned Node 24 fallback. Its `test` target builds/types-checks the packages
and runs unit/end-to-end tests as the unprivileged `node` user, with OpenSSL for
TLS fixtures and `procps` for child-process lifecycle checks:

```bash
docker build --target test -t signer-test .
```
