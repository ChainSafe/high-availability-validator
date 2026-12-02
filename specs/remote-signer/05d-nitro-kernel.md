# 05d - Nitro enclave kernel

Design of the Linux kernel in the Nitro enclave image. Parent: [05a](./05a-tee-aws.md) "Kernel".
Evidence: [what AWS built and why](../research/nitro-kernel-requirements.md), cited as R§n.
Build: [`enclave/kernel/`](../../enclave/kernel/README.md).

Status 2026-11-25: Linux 6.12.119 boots on real c6i, Graviton3 and Graviton4, with all D1–D20 retained.
[Hardware results and evidence](../research/nitro-kernel-hardware-results.md) cover the probe, transport,
attestation and test KMS release. **I10 source selection accepted by the 2026-12-01 clock policy: x86 uses TSC.**
Bounded pressure tests do not settle the fully hostile-parent memory risk. Production signer gates remain.

## Design rule

The enclave kernel is **AWS's enclave kernel, kept current**. It is not a kernel designed for our software.

| Rule | Reason |
| --- | --- |
| Baseline: AWS's latest published enclave configuration and command line (bootstrap `f718dea6`, Linux 6.6.79), "A" | It is what AWS's loader and hypervisor are tested against (R§6, R§9) |
| Direction: Amazon Linux's current microVM configurations, "B". They are the same file as its authors evolved it after 2020 (R§11.1) | The enclave's own configuration never took those changes. They show the intent of the people who wrote it |
| From B, adopt: security settings turned on, and code turned off | Mitigations, and less to attack |
| From B, do not adopt: anything it added for Firecracker (PCI, persistent memory, snapshots, new filesystems and network features) | A Nitro enclave has none of that hardware |
| From B, never adopt: a change that removes what Nitro needs (`VIRTIO_MMIO_CMDLINE_DEVICES`, `X86_MPPARSE`) | Invariants |
| Where A is stricter than B, keep A (`X86_KERNEL_IBT`, `INIT_STACK_ALL_ZERO`, Yama) | — |
| Invariants: what the Nitro environment depends on. Never changed | A kernel that differs here may not boot, or may boot only under QEMU (R§6, R§16) |
| Every other difference from the baseline is a **deviation**: listed, with its reason, AWS's own precedent if any, its risk on Nitro, and its test | AWS's design does not treat the guest kernel as a security boundary (R§3). A change must not assume AWS considered it |
| A deviation with no AWS precedent and no hardware result is not in a release | R§16, lesson 1 |

AWS's trust model, which the kernel inherits (R§3):

| Party | Trust | Reaches the kernel through |
| --- | --- | --- |
| Nitro hypervisor, enclave loader | Trusted | Everything |
| Parent instance, its kernel and operator | Hostile | virtio-vsock only |
| Software in the enclave | One trust zone: a compromise of any part is a compromise of the enclave | System calls |

## Invariants

What must hold for the kernel to be an enclave kernel at all. Source: AWS's files and statements.

| # | Invariant | Value | Enforced | R | Hardware 2026-11-25 |
| --- | --- | --- | --- | --- | --- |
| I1 | Image format | x86_64 `bzImage`, gzip; aarch64 raw `Image` | Build target; `required.config` | §6 | PASS: all three hardware boots |
| I2 | x86_64 header geometry | `PHYSICAL_START` = `PHYSICAL_ALIGN` = `0x1000000` | `required.config` | §6 | PASS: 98.7 MiB diagnostic EIF; final release size still needs qualification |
| I3 | aarch64 header | `text_offset` = 2 MiB, written after the build | `build.sh`, with a header check | §6 | 2 MiB and 0 both boot on G3/G4; keep guard pending maintainer decision |
| I4 | aarch64 address space | 39-bit, 4K pages | `required.config` | §6 | PASS: resolved 39-bit/4K configuration boots on G3/G4 |
| I5 | Command line | AWS's, byte for byte | Hash-pinned copy | §5 | PASS: input byte hashes preserved in EIF manifests |
| I6 | Device discovery | x86_64: `VIRTIO_MMIO_CMDLINE_DEVICES`, `X86_MPPARSE`; aarch64: device tree | `required.config`; tested (T2) | §6, §11 | PASS: x86 MMIO device lines; live vsock/NSM on all three |
| I7 | vsock | `VSOCKETS`, `VIRTIO_VSOCKETS` | `required.config` | §6, §11 | PASS: 160 custom payload cases per host, up to 4 MiB writes |
| I8 | NSM | Driver present before the application runs; passes messages through, parses nothing | `NSM` (upstream driver) | §7 | PASS: built-in driver, no module in bootstrap, verified attestation |
| I9 | Entropy | The NSM feeds the kernel pool through the hwrng mechanism | `HW_RANDOM` | §12 | PASS selection/getrandom; initial CRNG seed attribution unestablished |
| I10 | Clock | Elapsed-time source: x86_64 `tsc` or `kvm-clock`; aarch64 architectural counter. Keep PL031 RTC support for the ARM boot date | `required.config` for driver support; runtime source recorded | §13; [clock policy](#clock-policy) | PASS source selection under 2026-12-01 policy: x86 TSC; ARM architectural counter and PL031 date. Original x86 selection failure superseded by this decision |
| I11 | Console | 8250 on `ttyS0`; aarch64 from the device tree | `required.config` | §6 | PASS: debug consoles captured on both architectures |
| I12 | Root | gzip `cpio` ramdisk | `BLK_DEV_INITRD`, `RD_GZIP` | §6 | PASS: both gzip ramdisks unpack; no unpack failure |
| I13 | What AWS `init` does | `devtmpfs`, `proc`, `sysfs`, `tmpfs`, `devpts`, every cgroup controller as v1; a static PID 1 | `required.config`; tested (T2) | §6 | PASS boot compatibility: static AWS init; ten v1 controllers active |
| I14 | Measured, reproducible | The kernel and command line are in PCR0 and PCR1; the configuration is not measured, so the build must be reproducible | Two clean builds compared | §15 | CI kernel rebuilds and identical-input EIF repeat pass; independent Docker rootfs reproducibility not established |

### Clock policy

**Decided 2026-12-01:** trust AWS Nitro's hypervisor and its elapsed-time counter,
consistent with the trust model above. Either `tsc` or `kvm-clock` is acceptable
on x86_64; selecting one over the other is not a kernel release gate. The TSC
selection observed in [hardware qualification PR #18](https://github.com/ChainSafe/high-availability-validator/pull/18)
meets this revised I10. No kernel configuration or command-line change is required.

The counter supplies elapsed time between the clock class's periodic authenticated
external time-source rounds. Wall-time estimation and quorum policy belong to
[08](./08-clock.md#nitro-elapsed-time-decision). This is an accepted platform trust
assumption, not a new measurement or a claim that the kernel's wall clock is UTC.
Record clock availability and operation during qualification; separate proof
against malicious hypervisor counter manipulation is not required for Nitro.

## Deviations

Columns: **AWS enclave** is the value in AWS's 4.14 and 6.6 enclave configurations.
**AL microVM** is Amazon Linux's own later microVM guest configuration (5.10 / 6.1 / 6.18):
precedent from the same kernel team, under Firecracker, not under the enclave loader (R§11).

### In the branch

| # | Deviation | AWS enclave | AL microVM | Reason | Risk on Nitro | Hardware 2026-11-25 |
| --- | --- | --- | --- | --- | --- | --- |
| D1 | Linux 6.12.y | 4.14 shipped; 6.6.79 built | 6.18 current | The 4.14 blob has unfixed peer-reachable CVEs; AWS's 6.6 stopped in 2025-02; AWS's next step sets 6.12 as its floor (R§10, R§11) | **Large vsock packets may be corrupted** (R§14, N13). Newer code facing a hypervisor tested with older kernels | PASS bounded hardware compatibility/payload checks; N13 not reproduced |
| D2 | NSM built in | Module, loaded by `init` | — | Upstream since 6.8; AWS `init` skips a missing `nsm.ko`; AWS's next step accepts built in | Low. Turnkey and Enclavia do this | PASS normal attestation/KMS without nsm.ko |
| D3 | `MODULES` off | On | Off (5.10, 6.1) | Nothing is loaded after D2. AWS dropped module signing and relies on the measurement; no modules is stronger | Low. `olddefconfig` then builds AWS's `=m` options in: see D12 | PASS no /proc/modules; no module needed |
| D4 | AWS's vsock patch, ported to 6.12 | In 6.6; not in 4.14 | — | AWS's own fix for a deadlock | Declined upstream: unbounded guest memory (R§14). O4 | PASS bounded overload recovery; N7 untested, N8 hostile-kernel case open |
| D5 | `RANDOMIZE_BASE` on (KASLR) | **Off** | x86_64 on; aarch64 off in every version | Decided: [KASLR](#kaslr) | A kernel that does not boot; on aarch64 at worst no effect. One third-party hardware report in favor on each architecture (R§6.1) | PASS x86 addresses differ; G3/G4 log KASLR enabled |
| D6 | `DEVMEM` off | On | Off (5.10, 6.1) | Root cannot read physical memory | Low | PASS /dev/mem absent |
| D7 | `HARDENED_USERCOPY` | Off | On | Mitigation | Low | Boot/workload compatibility only; mitigation not fault-injected |
| D8 | `USER_NS` off | On; AWS changed `init` in 2024 so user namespaces work | On | Attack surface | Contrary to AWS's direction. Harmless unless the image uses them | Probe boots without user namespaces; policy decision O2 remains |
| D9 | `BPF_SYSCALL`, `DEBUG_FS`, `COREDUMP`, `KEXEC_FILE` off | On | On | Attack surface; no dumps | No precedent. Low: nothing in the boot path uses them | Boot/workload compatibility only; individual interfaces not all exercised |
| D10 | `INIT_ON_ALLOC_DEFAULT_ON`, `SECURITY_DMESG_RESTRICT` | Off | Off | Mitigation | No precedent. Low | Boot/workload compatibility; root kmsg read succeeds |
| D11 | `EXPERT` | Off | On in 6.18 | Needed to turn `COREDUMP` off | Changes defaults of other options. `required.config` guards the ones that matter | Boot/workload compatibility with resolved configuration |

### Committed 2026-11-25, in two commits

D12 and D13 follow AWS's own practice (`2a09b8d`). D14 to D19 have no AWS precedent and are one
separate commit, so a boot failure on Nitro can be bisected by reverting it.

| # | Deviation | AWS enclave | AL microVM | Reason | Risk on Nitro | Hardware 2026-11-25 |
| --- | --- | --- | --- | --- | --- | --- |
| D12 | `MEDIA_SUPPORT`, `I2C`, `X86_PKG_TEMP_THERMAL` off | `=m`, never shipped | Off | **Restores AWS's effective state.** D3 turned 44 x86_64 `=m` options into built-in code | None: AWS's images never contained them | Boot/workload compatibility; no removed driver needed by probe |
| D13 | `KPROBES` off; `SLAB_FREELIST_RANDOM`, `SHUFFLE_PAGE_ALLOCATOR` on; x86_64 `SCHED_STACK_END_CHECK` | On; off; off | Same as proposed | Follows Amazon Linux's current microVM posture | Low | Boot/workload compatibility; individual mitigations not fault-injected |
| D14 | No hardware RNG driver but the NSM (`HW_RANDOM_VIRTIO`, `HW_RANDOM_ARM_SMCCC_TRNG`, `HW_RANDOM_CN10K`, `TCG_TPM` off) | Built | Built | A driver without a quality value outranks the NSM (1024 against 1000). AWS's intent is that the NSM seeds the pool (R§12) | If Nitro delivers entropy through one of them, boot entropy changes. Turnkey ships this. N5 | PASS nsm-hwrng selected; crng early; CPU entropy remains possible |
| D15 | Lockdown, forced `confidentiality`; `PROC_KCORE`, `HIBERNATION`, `MAGIC_SYSRQ`, `DEVPORT` off | Off; on | Off; on | Root cannot read or replace the kernel | No precedent. Turnkey ships lockdown. QEMU: virtio-mmio discovery still works | PASS confidentiality lockdown and four prohibited paths absent |
| D16 | `PANIC_ON_OOPS`; `UBSAN_BOUNDS` with trap | Off | Off | A faulted kernel ends the enclave instead of continuing | No precedent. A kernel warning that AWS tolerated (R§9, 2025) would now be fatal if it were an oops | No oops/trap observed; deliberate panic/trap behavior not injected |
| D17 | Heap and stack: `INIT_ON_FREE_DEFAULT_ON`, `RANDOM_KMALLOC_CACHES`, no slab merging, `KFENCE`, `PAGE_TABLE_CHECK`, `ZERO_CALL_USED_REGS`, `RANDOMIZE_KSTACK_OFFSET_DEFAULT`, `DEBUG_WX`, `DEBUG_VIRTUAL`, `DEBUG_SG`, `DEBUG_NOTIFIERS`, `DEFAULT_MMAP_MIN_ADDR=65536` | Off | Off | KSPP | No precedent. Memory and time cost; the microVM configuration was tuned for density | Boot/workload compatibility; memory traces recorded, no mitigation proof |
| D18 | Interfaces off: `IO_URING`, `AIO`, `USERFAULTFD`, `BINFMT_MISC`, `LEGACY_TIOCSTI`, `LDISC_AUTOLOAD`, `VT`, `STAGING`, `KSM`, `INET_DIAG`, `PROC_PAGE_MONITOR`; x86_64 `IA32_EMULATION`, `MODIFY_LDT_SYSCALL`, `X86_MSR`, vsyscall none; aarch64 `COMPAT` | On | On | Attack surface | No precedent. Breaks 32-bit programs and anything using these calls | Node 26 probe/TLS/KMS compatible; full application/syscall coverage pending |
| D19 | `STATIC_USERMODEHELPER` with an empty path; `PROC_MEM_NO_FORCE`; Yama, Landlock; SELinux off | Off; SELinux built | Landlock on (6.1+) | KSPP; no policy is ever loaded | No precedent | Boot/workload compatibility; LSM initialization logged, no policy enforcement test |
| D20 | Unused code B removed: ACPI battery, AC, button, fan, thermal; HID and keyboard input; `UEVENT_HELPER`; the kernel self-test menu | On | Off | Follows B. An enclave has no such devices; `UEVENT_HELPER` makes the kernel run `/sbin/hotplug` | Booted on all three tested hosts | PASS hardware boot/workload compatibility |

### Assessment against the design rule

| Class | Deviations | Standing |
| --- | --- | --- |
| Restores AWS's effective state | D12 | Committed |
| AWS's own later practice (B) | D2, D3, D4, D5 on x86_64, D6, D7, D13, D20 | The chosen direction |
| Needed for D1 to make sense | D1 | Consistent; carries N13 |
| No AWS precedent, low boot risk | D9, D10, D11, D15, D17, D19 | Defensible as additions; each is ours to justify and to test on hardware |
| No AWS precedent, can change behavior on Nitro | D5, D14, D16, D18 | Committed; first to revert when bisecting a hardware failure |
| Contrary to AWS's direction | D8 | Open: O2 |

### KASLR

Kernel address space layout randomization: the kernel is placed at a different address on every
boot, so an attacker who can corrupt kernel memory cannot rely on knowing where anything is.

Decision 2026-11-25: **on, for both architectures.**

| Consideration | Finding |
| --- | --- |
| Security | The one hostile party, the parent, reaches the kernel remotely through vsock and cannot read kernel addresses. That is the attacker KASLR is strongest against |
| AWS's enclave kernel | Off. No reason stated; it is the 2018 microVM configuration, not a decision made for enclaves (R§4) |
| Amazon's current practice | On for x86_64 in every microVM configuration since 5.10. Off for aarch64 |
| Hardware evidence | Enclavia ships it on for both, with AWS's 16 MiB alignment, and reports booting on x86_64 and on Graviton3 and Graviton4. Turnkey ships it on for x86_64. Confirmed for our 6.12.119 probe on c6i/G3/G4: x86 placement differs; ARM logs KASLR enabled |
| Failure mode | Potential x86_64 failure: kernel does not boot; not observed in our qualification. aarch64: with no seed the kernel logs `KASLR disabled due to lack of seed` and runs unrandomized, which is what "off" would give |
| What it must not break | The loader's placement of the ramdisk. The decompressor avoids the ramdisk, command line and boot parameters; I2 keeps AWS's alignment |

It is the first deviation to revert if a kernel fails to boot on Nitro. T4 records whether it is
active on each architecture; a release note states it if it is not.

## Risks the design inherits

Not fixable in the kernel. Recorded so they are not mistaken for properties we provide.

| Risk | R |
| --- | --- |
| The hypervisor and the loader are trusted and closed. They are tested against AWS's kernels | §3, §6, §9 |
| No AWS statement that a custom kernel is supported | N1 |
| The parent shares the last-level cache with the enclave | §16, N12 |
| The kernel wall clock is not the signer's time authority; elapsed time uses the trusted Nitro counter | §13. Periodic authenticated external time and quorum policy: [08](./08-clock.md#nitro-elapsed-time-decision) |
| The command line was never reviewed for enclaves; `nomodules` does nothing | §5 |
| A verifier sees a hash, not a configuration | §15 |

## Tests

```mermaid
flowchart LR
  T1[T1 static] --> T2[T2 QEMU generic] --> T3[T3 QEMU nitro-enclave] --> T4[T4 Nitro hardware]
```

| # | Level | Shows | Does not show | State |
| --- | --- | --- | --- | --- |
| T1 | Static, every build | Source signature and pins; patch applies with zero fuzz; `required.config`; a diff of the resolved configuration against the baseline | Any run-time behavior | In the build, except the baseline diff: O5 |
| T2 | QEMU `microvm` / `virt`, own PID 1 (`--target node-test`) | Boots on both architectures; NSM driver registered; `AF_VSOCK`; virtio-mmio discovery; AWS init's mounts (10 cgroup controllers); lockdown state; no RNG but the NSM; two Node versions run | **The Nitro loader**, so none of I2 to I4 and not D5; the NSM device; vsock transport; AWS `init` itself | Passing |
| T2b | Two clean builds compared | I14, on one build platform | — | Passing |
| T3 | QEMU `-M nitro-enclave` (x86_64, QEMU ≥ 9.2) with `vhost-device-vsock` | The real EIF: AWS `init`, heartbeat, `/dev/nsm`, `rng_current`, PCR computation, real virtio-vsock traffic | QEMU's loader is not AWS's; unsigned attestation; aarch64 | Not built. Debian 13's QEMU lacks the machine. AWS recommends it for debugging (R§6) |
| T4 | Nitro hardware, both architectures, per release | [Probe qualification](../research/nitro-kernel-hardware-results.md): boot, payloads, state, attestation/KMS, comparisons | Full signer; 24-hour drift; unpatched kernel; adversarial parent kernel | Run on c6i/G3/G4. No deviations removed; I10 source selection accepted under the 2026-12-01 policy; bounded-test limitations recorded |
| T4b | QEMU ≥ 11.0 `-M nitro -accel nitro` on a Nitro instance | Runs a raw kernel and ramdisk on the real hypervisor and loader without building an EIF | — | Not needed: explicit EIF assembly and T4 succeeded |

T4 must settle, per architecture:

| Check | Settles |
| --- | --- |
| Boot to the heartbeat with AWS `init`, with and without each of D5, D14, D15, D16, D18 if a failure needs bisecting | I1 to I13 |
| A ramdisk as large as the release's, unpacked without error | I2 |
| Payloads above 32 KiB through vsock in both directions, compared byte for byte | D1, N13 |
| `KASLR enabled` (aarch64) or differing kernel addresses on two boots (x86_64) | D5, N2, N3 |
| `rng_available`, `rng_current`, time of `random: crng init done` | D14, I9, N5 |
| Record `current_clocksource`, `available_clocksource`, `/dev/ptp0`, date at boot and elapsed-counter progress; x86 accepts `tsc` or `kvm-clock`. A 24-hour drift run is optional characterization | I10, N6 |
| vsock saturation in both directions, with and without D4; guest memory under a parent that floods connection requests and reads nothing | D4, N7, N8 |
| aarch64 with `text_offset` left at 0 | I3, N4 |
| NSM attestation; KMS release in normal mode | 05a O2, O3 |

## Open items

| # | Decision | Options | Recommendation |
| --- | --- | --- | --- |
| O1 | D5, KASLR | — | **Decided: on for both.** See [KASLR](#kaslr). Confirmed active on c6i/G3/G4; see hardware results |
| O2 | D8, user namespaces off | Keep off; turn back on as AWS has it | Open. Off is safe for our image; on matches AWS's direction for general images |
| O3 | Baseline | — | **Decided 2026-11-25: A, moved in the direction B took** (design rule; R§11.1). Not B itself, not Amazon Linux 2023's package. Re-open if AWS merges CLI PR 755. **T4 probe completed on c6i/G3/G4; I10 source selection accepted 2026-12-01** |
| O4 | D4, the vsock patch | Carry; drop | Carry, as AWS's 6.6 does. Bounded saturation recovers on all hosts; closed-port traces retained. N7 and fully hostile-parent N8 remain open |
| O5 | T3, and a baseline diff in the build | — | Build QEMU with the `nitro-enclave` machine in the test image. Emit the difference from AWS's configuration as a build artifact, so every deviation is visible in review |
| O6 | N13, large vsock packets | Wait for hardware; cap writes in the signer below 32 KiB; revert the commit | Closed for this tested matrix: no corruption in 480 custom + 480 stock payload cases, including raw single 4 MiB sends. Requalify new kernel/hypervisor/instance combinations |
| O7 | Invariants in `required.config` | — | Done |
| O8 | Command line | Keep AWS's; write our own | Keep (I5). AWS has not reviewed it; changing it changes PCR0 and PCR1 and leaves AWS's tested path |
| O9 | Ask AWS: N1, N9, N10, N14, N15 | — | Ask through support |
| O10 | N11: NSM fix `937cd823bb2c` is not in 6.12.119 | — | Read it against 6.12.119 |
| O11 | Run-time checks that belong to the image, not the kernel: `rng_current` is `nsm-hwrng`, the clock source, sysctls | — | Probe records RNG, clock, lockdown and interfaces on hardware. Production startup enforcement/sysctl policy remains [02](./02-signer.md), TODO 27 |

The hardware-status columns describe this probe and workload, not proof of each mitigation's
security properties. Explicit EIF assembly (TODO 27's Nitro portion), normal-mode measurement
verification, KMS release/rejection and the ARM offset comparison are implemented in
[`enclave/hardware`](../../enclave/hardware/README.md). The 24-hour drift and unpatched-D4
comparisons in the wider T4 matrix were explicitly excluded from this qualification.
