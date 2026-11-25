# Nitro guest kernel and Node.js compatibility

Checked **2026-11-24**, before implementation. Scope: the signer inside the enclave,
on x86_64 and aarch64. Local build results belong in
[the kernel README](../../enclave/kernel/README.md); none of the existing work has
been validated on Nitro hardware.

## Recommendation

Use **Node 26.13.1 with glibc**, retaining **24.22.3** as the fallback, on a
maintained **Linux 6.12 LTS** guest kernel. Start with **6.12.119**, released
November 23. Keep AWS's microvm configuration, build the upstream NSM driver in,
and carry a reviewed port of AWS's vsock deadlock fix. Resolve current releases
into immutable build inputs, then qualify the resulting images for deployment.
Do not compile Node solely to accommodate 4.14.

This is a small downstream kernel build, but it is still **our security-update
responsibility**. AWS hypervisor maintenance and parent-instance patching do not
update the kernel embedded in an EIF. The enclave is a separate VM. [AWS's image
description](https://github.com/aws/aws-nitro-enclaves-sdk-bootstrap/blob/f718dea60a9d9bb8b8682fd852ad793912f3c5db/README.md)

## What staying current involves

**`libatomic` is a packaging dependency, not a reason to avoid Node 26.** It is
a small standard runtime library used for atomic memory operations. The official
Debian Node image supplies it; when extracting a minimal filesystem, include it
with Node's other shared libraries. Our guest runtime test checks that packaging.
Its updates come from the distribution, alongside glibc and the C++ runtime.
The exported parent-host Node binary needs the host's libraries: install
`libatomic` and `libstdc++` on Amazon Linux 2023 as well ([setup](../../enclave/README.md)).

**Use the newest patch of a supported LTS line.** For Node, adopt 26 now and test
the next LTS major before migrating. For Linux, consume all 6.12.y fixes and move
to a newer LTS line before 6.12 support ends. A maintained older LTS receives
backported fixes; staying secure does not require adopting each new kernel major.
Runtime libraries and native dependencies need updates too. Node and Linux fixes
are maintained upstream; we own integrating, testing and deploying them.

**Each update is an image release.** Build and test a replacement EIF, authorize
its measurements, and restart enclaves onto it. Running enclaves do not receive
updates automatically. The workflow now selects and builds the newest 6.12.y and
Node 26/24 releases, including refreshed Node image digests, on each weekly,
manual or relevant PR run. All jobs share a saved version/hash manifest; local
Dockerfile defaults remain the reviewed baseline. The compiler image and package
snapshot remain a separately reviewed pair. A release owner reviews the
patch/configuration differences, runs
Nitro validation, and promotes the image. This is manageable if it is routine,
but should not be treated as a one-time kernel compilation.

## Version matrix

| Component | Verified version / requirement | Consequence |
| --- | --- | --- |
| Latest Node 26 LTS | 26.13.1; scheduled EOL April 2029 | Preferred runtime |
| Latest Node 24 LTS | 24.22.3; scheduled EOL April 2028 | Supported fallback; the repo's 24.22.1 floor is older |
| Node 24.22.3 and 26.13.1, Linux x64 / arm64, glibc | Tier 1: kernel ≥4.18, glibc ≥2.28 | AWS's 4.14 guest is below the documented floor |
| Node 26.13.1, Linux x64, musl | Tier 2: kernel ≥6.12, musl ≥1.2.5 | Does not establish arm64 musl support; prefer glibc for both architectures |
| Node 24.22.3, Linux x64, musl | Experimental | Another reason to avoid Alpine for this signer |
| Node development `main` | glibc x64 / arm64: kernel ≥5.14, glibc ≥2.34 | 6.12 plus modern glibc meets these current floors; future support is not guaranteed |
| Debian 12 Bookworm runtime | glibc 2.36; LTS through June 30, 2028, including amd64/arm64 | Qualify a successor runtime base before then; distro libraries have their own lifecycle |
| Nitro CLI v1.5.3 checked-in blobs | 4.14.256-209.484.amzn2, both architectures | A new CLI version does not imply a new bundled guest kernel |
| AWS bootstrap source at `f718dea60a9d` | 6.6.79, last commit February 2025 | Different from the CLI blobs; rebuilding it unchanged is not a current security baseline |
| Upstream 6.12 LTS | 6.12.119; projected EOL December 2028 | Covers Node 24's lifetime, but requires another kernel qualification before Node 26's EOL |
| Alternatives | 6.6.163: EOL December 2027; 6.18.65: December 2028 | 6.18 currently buys no longer support window than 6.12 |

Sources: [Node releases](https://github.com/nodejs/node/releases),
[release schedule](https://github.com/nodejs/Release/blob/main/schedule.json),
[24.22.3 platform table](https://github.com/nodejs/node/blob/v24.22.3/BUILDING.md#platform-list),
[26.13.1 platform table](https://github.com/nodejs/node/blob/v26.13.1/BUILDING.md#platform-list),
[development table](https://github.com/nodejs/node/blob/main/BUILDING.md#platform-list),
[Debian Bookworm lifecycle](https://www.debian.org/releases/bookworm/),
[CLI x86 config](https://github.com/aws/aws-nitro-enclaves-cli/blob/536dca352e130e23bb39b6227753c91ad702048d/blobs/x86_64/bzImage.config),
[CLI arm config](https://github.com/aws/aws-nitro-enclaves-cli/blob/536dca352e130e23bb39b6227753c91ad702048d/blobs/aarch64/Image.config),
[AWS kernel recipe](https://github.com/aws/aws-nitro-enclaves-sdk-bootstrap/blob/f718dea60a9d9bb8b8682fd852ad793912f3c5db/kernel/kernel.nix),
[kernel releases](https://www.kernel.org/),
[projected kernel lifetimes](https://www.kernel.org/category/releases.html).

These are support floors, not a claim that every program immediately fails on
4.14. Node explicitly allows that older kernels may work. Passing a smoke test
there would not make the combination supported. Conversely, meeting the floor
does not qualify a custom microvm configuration: we must test the actual image.
Vendor backports also mean an old version string alone is not a CVE inventory.

## Integration details that matter

- **Userspace is separate from the kernel.** Use a digest-pinned Debian glibc
  runtime. Preserve Node's dynamic loader and complete shared-library closure,
  including `libstdc++`, `libgcc_s`, and **libatomic for Node 26**, plus the chosen
  CA roots. Copying only `node` into `scratch` is insufficient.
  [Node binary requirements](https://github.com/nodejs/node/blob/v26.13.1/BUILDING.md#official-binary-platforms-and-toolchains)
- **Native addons need their own validation.** Test `@chainsafe/blst` and the
  Zig N-API addon with both Node majors and CPU architectures. Kernel compatibility
  does not establish addon or package-engine compatibility. Build with Zig 0.16.0
  and baseline CPUs. The current root and package engines only admit Node 24.
- **NSM is upstream from 6.8.** `CONFIG_NSM=y` removes the out-of-tree NSM patch
  and module-version coupling. Omit `nsm.ko`: AWS's `init` skips an absent file,
  but tries to load a present one. The driver registers an RNG; confirm successful
  `getrandom()` and attestation on Nitro before claiming boot entropy is qualified.
  [NSM driver](https://github.com/torvalds/linux/blob/v6.12/drivers/misc/nsm.c),
  [AWS init](https://github.com/aws/aws-nitro-enclaves-sdk-bootstrap/blob/f718dea60a9d9bb8b8682fd852ad793912f3c5db/init/init.c#L356-L370)
- **Keep the vsock fix.** AWS removes RX pushback that can deadlock when both
  parent and enclave TX queues fill. The branch's 6.6 patch does not apply to
  6.12.118. Port it against the selected stable source, preserving newer locking
  and accounting fixes; reject patch drift instead of applying with fuzz. Removing
  the guard also makes bounded application queues and hostile-peer load testing
  important; do not assume per-stream credits bound every control-message queue.
  [AWS patch and rationale](https://github.com/aws/aws-nitro-enclaves-sdk-bootstrap/blob/f718dea60a9d9bb8b8682fd852ad793912f3c5db/kernel/0001-vsock-virtio-Remove-queued_replies-pushback-logic.patch)
- **Keep the arm64 loader adjustment.** AWS writes a 2 MiB `text_offset` into
  the Image header. Preserve and validate that adjustment and both architectures'
  command lines. Retain bootstrap filesystem/cgroup requirements and Node's ELF,
  Unix sockets, epoll, futex, timers, and random interfaces. Do not disable JIT
  or WebAssembly casually: signer dependencies can require them.
  [AWS kernel recipe](https://github.com/aws/aws-nitro-enclaves-sdk-bootstrap/blob/f718dea60a9d9bb8b8682fd852ad793912f3c5db/kernel/kernel.nix)

## Keeping the maintenance burden bounded

1. **Track one stable line.** Take complete 6.12.y updates, not a handpicked CVE
   subset. Monitor stable releases, linux-cve-announce, Node security releases,
   Debian runtime updates and AWS bootstrap/CLI changes. Assign a release owner;
   proposed cadence: weekly review, expedited release for relevant urgent fixes.
   Kernel CVE assignment follows fixes and is deliberately conservative, so a
   scanner alone is not an update policy.
   [Kernel CVE process](https://docs.kernel.org/process/cve.html)
2. **Freeze releases, not security updates.** Verify upstream signatures when
   accepting new source pins; pin tarball hashes, compiler image, package snapshot,
   patch, configs and Node image. Record tool versions and artifact hashes. Build
   twice from clean trees and compare; a cached rebuild proves nothing. Fix build
   timestamps, host/user and build number. Cross-host reproducibility requires
   testing or a fixed build-platform architecture.
   [Kernel reproducibility](https://docs.kernel.org/kbuild/reproducible-builds.html)
3. **Automate selection, builds and tests; review promotion.** CI builds both
   architectures, checks configuration invariants, boots the resulting kernels with
   both Node runtimes, and retains logs. Hardware tests qualify releases, including
   vsock pressure, NSM/KMS and production-mode measurements. An upstream patch that
   supersedes ours should trigger explicit removal and retesting.
4. **Replace EIFs and restart.** Kernel/bootstrap changes alter PCR0/PCR1;
   application/runtime changes alter PCR0/PCR2. Admit the tested new measurement
   set, canary, roll replacements, then revoke the old set. Revocation prevents
   future release; it does not erase keys already held by a running old enclave.
   Preserve slashing protection throughout. A locked measurement policy requires
   new keys/bundles or an explicitly designed upgrade authority: resolve that
   before production, not during an emergency patch.
   [AWS measurements](https://docs.aws.amazon.com/enclaves/latest/user/set-up-attestation.html)
5. **Plan the next LTS qualification in early 2028.** Replace the Bookworm runtime
   base before June 30 and the 6.12 kernel before December; check distro package
   support as well as release-level dates. Published support dates can change.
   Neither this selection nor Node's development branch proves future compatibility.

Using a distribution-maintained kernel could transfer patch backporting work,
but only if its image format, built-in drivers, bootstrap and Nitro transport
behavior are verified. Generic distro packages are not established drop-in EIF
kernels. Building AWS's unchanged 6.6.79 recipe or downgrading Node avoids none of
the stale-guest maintenance issue. For the current branch, 6.12 with one documented
patch is the smallest justified next step.

## Qualification boundary

Local gates: source integrity; strict patch application; final configuration;
clean-build reproducibility; boot x86_64 and arm64; run Node 26.13.1 and 24.22.3
under **those guest kernels**, exercising crypto, workers, WASM, timers and socket
I/O; test signer and native addons. Ordinary Docker tests use Docker's host kernel
and cannot establish guest-kernel compatibility.

Nitro gates: real EIF/bootstrap boot, `/dev/nsm` ioctl compatibility, early entropy,
attestation verification and non-debug KMS release, TLS through the vsock bridge,
bidirectional queue saturation/reconnects, resource limits, and image upgrade
with retained slashing history. QEMU cannot prove those hypervisor-specific facts.
This work is a kernel/runtime foundation. The forwarder and NTS adapter are built;
their Nitro qualification, attested KMS integration and complete EIF packaging
remain tracked in the signer specification.
