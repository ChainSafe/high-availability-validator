# Nitro enclave guest kernel: what AWS built and why

Researched **2026-11-25**. Question: what is the kernel AWS ships for Nitro Enclaves, what was it
designed for, what did its authors assume, give up and fix, why has it not changed since 2022,
and what happened to others who replaced it. The goal is a kernel that is faithful to that
design. What our own software needs is not an input here.

Derived requirements: [05d](../remote-signer/05d-nitro-kernel.md).

How to read this document:

| Mark | Meaning |
| --- | --- |
| **AWS** | AWS documentation, an AWS repository file or commit message |
| **AWS engineer** | An AWS employee, in a public review thread or issue. Not an official position |
| **Measured** | Our own comparison of published files. Reproducible from the commits given |
| **Third party** | Anyone else. An observation, not a guarantee |
| **Inference** | Our conclusion. Always labelled |

Every fact has a source id from [Sources](#sources), read on the research date.
[Not established](#not-established) retains the original questions and their current status.
Our [2026-11-25 hardware qualification](nitro-kernel-hardware-results.md) adds direct evidence
from c6i, Graviton3 and Graviton4; it does not replace AWS support statements.

## 1. Findings

| # | Finding | Kind |
| --- | --- | --- |
| 1 | AWS did not design a kernel for enclaves. The shipped kernel is Amazon Linux 2's 4.14 source built with Amazon Linux's **microVM** configuration, the one made for Firecracker guests. It differs from Firecracker's published 4.14 configuration by one option on x86_64 | Measured, §4 |
| 2 | An AWS engineer describes it as "a standard Linux kernel with a small difference: It carries a special kernel module driver for the Nitro Secure Module" | AWS engineer, §4 |
| 3 | That configuration was tuned for Firecracker's goals: "secure", "high density", "ephemeral compute". Its command line is Firecracker's default, whose stated reasons are boot time | AWS, §5 |
| 4 | In AWS's design the guest kernel is **not a security boundary**. The hypervisor isolates; the attestation measures the whole image. AWS dropped module signing on exactly that argument | AWS engineer, §3, §7 |
| 5 | AWS's own engineers say the configuration is not minimal ("gpu drivers and scsi drivers") and that the command line was never reviewed for enclaves | AWS engineer, §7 |
| 6 | The enclave loader is AWS firmware, validated against AWS's kernel only. A third party's kernel booted under QEMU and failed on Nitro until it restored AWS's header geometry | Third party, §6 |
| 7 | AWS closed real holes over time: no entropy at boot, parent and enclave on sibling cores, a vsock deadlock, a parser in the kernel, opaque binaries | AWS, §9 |
| 8 | The shipped kernel is frozen at a January 2022 build. Upstream 4.14 ended January 2024. Amazon Linux 2 marks at least two peer-reachable vsock CVEs "No Fix Planned" | AWS, §10 |
| 9 | AWS built a 6.6 replacement in 2024 and never shipped it in the CLI: "pending some additional testing and preparation". No reason beyond that is public | AWS engineer, §10 |
| 10 | AWS's direction (open PR, 2026-06): stop shipping a kernel; build enclaves from **Amazon Linux 2023 kernel packages**, 6.12 or newer | AWS, §11 |
| 11 | Amazon Linux's newer microVM configurations differ from the enclave's: modules off, `/dev/mem` off, kprobes off, heap hardening on; KASLR on for x86_64 and **off for aarch64** in every version | Measured, §11 |
| 12 | Kernels at or after 6.12.68 send large vsock packets in a form a third party reports the Nitro hypervisor corrupts. 6.12.119 contains that change; our bounded hardware tests did not reproduce corruption | Third party + Measured, §14; [hardware](nitro-kernel-hardware-results.md) |
| 13 | AWS's vsock patch was declined upstream: it trades a deadlock for unbounded guest memory. Its author opened a still-open AWS issue about enclave out-of-memory under vsock load | AWS engineer, §14 |

## 2. What an enclave is

| Statement | Source | Kind |
| --- | --- | --- |
| "An enclave is a virtual machine with its own kernel, memory, and CPUs. It is created by partitioning memory and vCPUs from a Nitro-based parent instance." | [D3] | AWS |
| "An enclave is a VM, running on the same host as the primary VM, that launched the enclave. They are siblings." | [K1] | AWS engineer |
| "all you can actually control are the -smp, -m, -kernel and -initrd parameters. The only I/O channel you have ... is a vsock channel which is configured by the host on your behalf." | [K2] | AWS engineer |
| "It is virtio-mmio for the enclave and virtio-pci for the parent. The enclave is a microvm." | [K3] | AWS engineer |
| "It sees a Firecracker like device model with virtio-vsock to communicate to the parent as well as a special virtio-mmio device called \"NSM\"" | [K7] | AWS engineer |
| "The documentation says that Nitro Enclaves are based on Firecracker. AWS has never made that statement." | [Q3] | AWS engineer |
| "The Nitro hypervisor is based on core KVM technology." | [L1] | AWS |
| Why created at run time: "You would also need to preprovision the image that runs in the enclave, which is usually only determined at runtime." | [K5] | AWS engineer |

## 3. Trust model and assumptions

| Statement | Source | Kind |
| --- | --- | --- |
| "a Nitro enclave considers the EC2 instance to reside outside of its trust boundary. Therefore, a Nitro enclave shares no memory or CPU cores with the customer instance." | [D8] | AWS |
| "A Nitro enclave has the same level of protection from the cloud operator as a normal Nitro-based EC2 instance" | [D8] | AWS |
| "The Nitro hypervisor running on the host ensures memory and CPU isolation between the primary VM and the enclave VM." | [K1] | AWS engineer |
| "You have to have a root of trust somewhere. That root then checks and attests everything it runs." Firmware is "in the trusted base" | [K6] | AWS engineer |
| "I would rather not like to give the parent too much control over what memory actually means, outside of donating a bucket of it." | [K6] | AWS engineer |
| "A Nitro Enclave inherits the same isolation and side-channel mitigations as every other EC2 instance running on the same server processor." | [D9] | AWS |
| "To significantly reduce the attack surface area, a Nitro enclave also has no IP networking and offers no persistent storage." | [D8] | AWS |
| vsock "is the only channel of communication that an enclave can use to interact with external services." | [D3] | AWS |
| What the customer must do inside the enclave | Not stated anywhere found. Only the generic shared-responsibility text [D6] | — |

Inference from the above and §7: the design places security in three things outside the guest
kernel: the hypervisor's isolation, the absence of devices, and the measurement of the whole image.
The guest kernel is the customer's software, measured but not hardened by AWS. This explains
every "sacrifice" in §8: none of them weakens what AWS relies on.

Trail of Bits states the same model from the outside: the parent's kernel "is controlled by the
attacker", "the hypervisor is trusted", and "compromise of a single enclave component should be
treated as a total enclave compromise" [A2].

## 4. Where the kernel came from

Measured by comparing published configuration files, option by option.

| Comparison | Options that differ | Source |
| --- | --- | --- |
| Bootstrap's first configuration (2020-11, Linux 4.14.204) vs Firecracker's `microvm-kernel-config` of 2020-04 | **1** (`LDISC_AUTOLOAD`) | [B10] [FC1] |
| Bootstrap's 2022-02 configuration vs the CLI's 4.14.256 blob configuration | **0** | [B10] [C1] |
| CLI x86_64 blob configuration vs Firecracker's 4.14 microVM configuration (2024) | **6**: the enclave adds `DYNAMIC_DEBUG`; Firecracker's has 5 options Amazon Linux added after the blob was built | [C1] [FC2] |
| CLI aarch64 blob configuration vs Firecracker's | 18: the enclave uses a 39-bit address space where Firecracker's later file uses 48, plus `DYNAMIC_DEBUG` and later additions | [C1] [FC2] |
| Bootstrap's 6.6.38 configuration (2024-07) vs its 2022 one | 525: the same file carried forward to a new kernel | [B10] |

What those files are:

| Statement | Source | Kind |
| --- | --- | --- |
| "We use these configurations to build microVM-specific kernels vended by Amazon Linux. microVM kernel source code is published in the Amazon Linux linux repo under tags in the form of `microvm-kernel-*`" | [FC3] | AWS |
| Firecracker's configuration differences are tracked "comparing to the AL ones" | [FC4] | AWS |
| CLI blob version string: `4.14.256-209.484.amzn2`, built 2022-01-11 by `mockbuild`, gcc 7.3.1 | [C1] | AWS |
| "The enclave kernel is based on the v4.14 Amazon Linux kernel" (branch link only; no tag, package or recipe) | [C3] | AWS |
| "This kernel is a standard Linux kernel with a small difference: It carries a special kernel module driver for the Nitro Secure Module (NSM)." | [G1] | AWS engineer |
| "With these patches in place, upstream Linux has everything that's needed to run inside a Nitro Enclave." (NSM driver, merged in 6.8) | [K8] | AWS engineer |

Conclusion (inference): the enclave kernel is Amazon Linux's general microVM guest kernel plus
the NSM driver. The file name `microvm-kernel-config-*` is Firecracker's. No enclave-specific
kernel design exists to recover; the design to be faithful to is the microVM guest kernel, in the
environment of §6.

Why 4.14: not stated anywhere found. In 2020, 4.14 was Amazon Linux 2's default kernel and
Firecracker's supported guest kernel [FC1] (inference).

## 5. What the microVM configuration was designed for

| Statement | Source |
| --- | --- |
| "these kernel configurations are tuned to be secure and to use the host's resources as optimally as possible, specifically allowing for as many guests to be running concurrently as possible (high density)" | [FC5] |
| "Firecracker is intended for ephemeral compute (short-lived environments, not intended to run indefinitely)" | [FC5] |
| Density is bought with limits: "reduce virtual memory areas of the guest"; a 39-bit address space on aarch64 broke a program that expected 48 | [FC5] |
| "kernel configurations found in this repo should be used to build exclusively the aforementioned Amazon Linux kernels. We do not guarantee that using these configurations to build upstream kernels, will work" | [FC3] |
| Firecracker's threat model: "all vCPU threads are considered to be running malicious code as soon as they have been started" | [FC6] |

The last row matters: Firecracker assumes the **guest is hostile** and protects the host. The
guest kernel's configuration protects the guest's tenant only incidentally. An enclave reverses
the direction of trust (the guest holds the secret, the parent is hostile), with the same guest
configuration.

### Command line

Unchanged since CLI v0.1, 2020-10-22 [C12]:

```text
x86_64   reboot=k panic=30 pci=off nomodules console=ttyS0 i8042.noaux i8042.nomux i8042.nopnp i8042.dumbkbd random.trust_cpu=on
aarch64  reboot=k panic=30 pci=off nomodules console=ttyS0 random.trust_cpu=on root=/dev/ram0
```

AWS has published no reason for any parameter in the enclave, and has an open issue, opened by
AWS: "We should review these command line parameters to ensure they are appropriate for the
Nitro Enclaves kernel" [B8]. The reasons below are Firecracker's [FC3]; applying them to the
enclave is inference.

| Parameter | Firecracker's reason | In the enclave |
| --- | --- | --- |
| `reboot=k` | "shut down the guest on reboot, instead of rebooting" | A reboot ends the enclave |
| `panic=30` | Firecracker uses `panic=1`: "on panic, reboot after 1 second" | 30 s; reason not found |
| `pci=off` | "instructs the guest kernel to avoid PCI probing" | No PCI bus is used |
| `nomodules` | Firecracker's parameter is `nomodule`. It fixed the spelling in 2023: "The old argument was not recognized by the kernel and incorrectly forwarded to init binaries as argv" [FC7] | **Has no effect.** `init` loads `nsm.ko` regardless |
| `console=ttyS0` | Firecracker removed it in 2018 for boot time | Kept: debug-mode output |
| `i8042.noaux`, `.nomux`, `.dumbkbd` | "(save boot time)" | An AWS test commit: "An enclave exposes no i8042, so the probe spins for the driver's full 500ms timeout" [FC8] |
| `i8042.nopnp` | Same set; Firecracker dropped it in 2025 | Still present |
| `random.trust_cpu=on` | Not Firecracker's | AWS engineer, 2021: "only works on Linux kernels > 4.19" [C9]. So it did nothing on the shipped 4.14 kernel (inference) |
| `root=/dev/ram0` (aarch64) | — | Makes `/` a `ramfs` without xattr, by a third party's analysis; no AWS reply [B8] |

## 6. The environment the kernel must fit

No bootloader and no guest firmware. The loader is part of the enclave device.

| Statement | Source | Kind |
| --- | --- | --- |
| "There is no \"entry point\" per se. You prepopulate at target bzImage into the enclave memory ... Everything before that (enclave firmware, etc.) is provided by the enclave environment." | [K2] | AWS engineer |
| "The loader is implemented by the enclave device ... Today, it only does bzImage though IIRC" | [K6] | AWS engineer |
| Why: "That allows us to simplify the device model dramatically: There is no need to create a virtual flash region"; "what's the point of sticking to such terrible legacy boot paths?" | [K6] | AWS engineer |
| EIF: "a very dumb container format that has a trivial header, a section with the bzImage and one to many sections of initramfs" | [K4] | AWS engineer |
| "It's a single EIF file for a good reason. There are checksums in there and potentially signatures too, so that ... the enclave can attest itself." | [K5] | AWS engineer |
| The EIF "needs to be loaded at offset 0x800000 of the address space donated to the enclave" | [K3] [L1] | AWS |
| x86_64: "the kernel section data has to be a `bzImage`"; aarch64: "an uncompressed kernel `Image` file" | [F1] | AWS |
| aarch64: "The Nitro Enclaves loader on aarch64 loads the target image at the image provided target address." AWS writes `text_offset` = 2 MiB into the header | [B2] | AWS |
| "The enclave VM has its own kernel and follows the standard Linux boot protocol" | [L1] | AWS |
| A promised public description of "the enclave view of the world" was not found | [K3] | — |

Devices:

| Device | x86_64 | aarch64 | Source |
| --- | --- | --- | --- |
| Discovery | Appended to the command line: `virtio_mmio.device=4K@0xd0000000:5 virtio_mmio.device=4K@0xd0001000:6`. "PnP ACPI: disabled" | Device tree, no ACPI, no UEFI (third party) | [Q2] [T7] [T5] |
| vsock | virtio-mmio | same | [L1] |
| NSM | virtio device id 33: attestation, PCR state, entropy | same | [L2] |
| Interrupts | "local APIC and IOAPIC" | GIC (configuration) | [L1] [B4] |
| Console | 8250 at `0x3f8`; reachable only in debug mode, through a hypervisor vsock port | 8250-compatible node at `0x40001000` (third party) | [T7] [Q2] [T5] |
| Clock | `kvm-clock`, `tsc` | No paravirtual wall clock; PL031 RTC (third party) | [T7] [A2] [T5] |
| Keyboard controller | None | None | [FC8] |
| Storage, network | None | None | [L1] [D8] |

Header geometry AWS's kernels have, measured in every AWS configuration [C1] [B4]:

| Property | Value | Why it matters |
| --- | --- | --- |
| x86_64 `PHYSICAL_START`, `PHYSICAL_ALIGN` | `0x1000000` (16 MiB) both | A third party's kernel with the upstream default alignment of 2 MiB failed on Nitro: "the initrd sits about 10 MiB **inside** the extraction window". The fix "simply restores the exact header geometry of the only kernel AWS's firmware was ever validated against". "QEMU is unaffected, which is why CI passed" [T5] |
| x86_64 compression | gzip | — |
| x86_64 `RANDOMIZE_BASE` | off | KASLR moves the kernel at boot. Never enabled by AWS in an enclave. A third party ships it on, with 16 MiB alignment, and reports booting on Nitro [T5] (§6.1) |
| aarch64 `text_offset` | 2 MiB, written after the build | [B2] |
| aarch64 address space | 39-bit, 4K pages | Density [FC5] |
| aarch64 `RANDOMIZE_BASE` | off | Also off in every Amazon Linux microVM configuration (§11). A third party ships it on and reports booting on Graviton3 and Graviton4 [T5] (§6.1) |

A 2022 report of the same symptom on a custom 5.16 kernel was never resolved: "an initramfs
decompression error ... It's as if the cpio stream was somehow corrupted in the middle", QEMU
fine [C4]. Linking it to the alignment is inference.

### 6.1 Kernel address randomization (KASLR)

KASLR places the kernel at a different address on every boot, so an attacker who can corrupt
kernel memory cannot rely on knowing where anything is.

| Fact | Source | Kind |
| --- | --- | --- |
| AWS's enclave configurations, 4.14 and 6.6: off on both architectures | [C1] [B4] | Measured |
| Amazon Linux microVM configurations 5.10, 6.1, 6.18: on for x86_64, off for aarch64 | [FC2] | Measured |
| Enclavia's kernel: `RANDOMIZE_BASE=y` on both, `PHYSICAL_ALIGN=0x1000000`; reported booting on x86_64 (m8a) and aarch64 (c7g, c8g). Their notes on Graviton3 say "without E0PD, KASLR forces KPTI on"; they do not state that they saw `KASLR enabled` | [T5] | Third party |
| Turnkey: `RANDOMIZE_BASE=y`, x86_64; its hardware result is not public | [T1] | Third party |
| StageX `linux-nitro`, tested on Nitro: off | [T2] | Third party |
| x86_64: the `bzImage` decompressor picks the address and avoids the ramdisk, the command line and the boot parameters (`MEM_AVOID_INITRD`, `MEM_AVOID_CMDLINE`, `MEM_AVOID_BOOTPARAMS`) | [L14] | — |
| aarch64: the seed is `/chosen/kaslr-seed`, else the RNDR instruction, else none. With none the kernel logs `KASLR disabled due to lack of seed` and boots without randomization | [L9] | — |

So enabling it is a deviation from AWS's kernel with one third-party hardware report in its
favor on each architecture. A failure would be a kernel that does not boot, not a kernel that
is silently weaker; on aarch64 the worst case is that it does nothing.

AWS `init` (PID 1, first ramdisk) [B9]: loads `nsm.ko` if present; heartbeat `0xB7` to CID 3 port
9000; moves `/rootfs` to `/`; mounts `proc`, `tmpfs`, `devpts`, `sysfs`; mounts every enabled
cgroup controller as a v1 hierarchy; runs the command; reboots when it exits. Any failure before
the command ends the enclave. `init` must be static: "you do not have any dynamic linker inside
the environment" [B11].

## 7. Decisions AWS made about the kernel

| Decision | Stated reason, or evidence | Kind |
| --- | --- | --- |
| Reuse the microVM guest kernel | None stated. §4 | Measured |
| NSM as a loadable module, loaded by `init` | "While it's possible to build this driver as an out of tree module, it's easier to compile the target kernel and the nsm.ko module in a single go." | AWS engineer [G1] |
| The kernel passes NSM messages through; it does not parse them | "This current interface allows the hypervisor to extend the existing functionality at any time, and the Linux kernel does not have to change anything"; "the less parsers we have in the kernel, the safer we are" | AWS engineer, kernel maintainer [K9] |
| NSM interface kept as is | "it's there to stay because it's what the hypervisor has been exposing for the last 2 years"; "in hindsight the NSM device probably should have been a reserved vsock CID and the hwrng one should have just been virtio-rng" | AWS engineer [K7] [K9] |
| Module signing: on in 4.14, **off** in 6.6 | "For the use case here with the kernel going to be used in a highly constrained environment with other measures to validate integrity of the full enclave image, I am going to disable module signing." | AWS engineer [B5] |
| Pin the full emitted `.config`, not a fragment | "without a mechanism to audit them we may slip functionality in that we don't want in" | AWS engineer [B12] |
| Own fixed configuration, not a distribution's | "it can mask some things that go into the kernel ... Going the route of a fixed config we own seemed more appealing" | AWS engineer [B12] |
| Configuration left larger than needed | "Ideally we should spend some time to make these base configurations actual `micro-vm` configs. As they are right now they build a bunch of stuff we will probably never need inside an enclave (I saw some gpu drivers and scsi drivers scroll by...)" | AWS engineer [B12] |
| User namespaces kept working | `init` changed in 2024 so that "the creation of user namespaces" works | AWS [B9] |
| Full cores only | "Running both parent and enclave on the same core can *potentially* lead to L2 cache leakage, so we decided not to go with it" | AWS engineer [K5] |
| Carry the vsock patch in the 6.6 kernel | §14 | AWS [B2] |

Security posture of AWS's enclave configurations, 4.14 and 6.6 alike [C1] [B4]: KASLR off;
modules on with forced loading allowed; `/dev/mem`, `/proc/kcore`, kexec, hibernation, BPF, user
namespaces, debugfs, kprobes, SysRq, core dumps all on; SELinux built, no policy; stack protector,
`STRICT_KERNEL_RWX`, `VMAP_STACK`, `FORTIFY_SOURCE`, slab freelist hardening, page-table
isolation and retpolines on. A general-purpose guest kernel with the standard exploit mitigations
of its time and no attack-surface reduction.

## 8. What AWS gave up

| Sacrifice | Evidence | Kind |
| --- | --- | --- |
| The hypervisor and AWS stay in the trusted base, unlike SGX or SEV. To that comparison: "Yeah, that worked really well, didn't it? ;)" | [K5] | AWS engineer |
| Whole cores are taken from the parent | [K5] [L1] | AWS |
| A non-standard boot interface. A KVM maintainer: "that is absolutely not what the KVM API looks like" | [K2] | Third party |
| Debugging: "can be difficult for debugging due to its roots in security" | [Q1] | AWS engineer |
| No SEQPACKET on vsock: "our vsock device does not expose this feature" | [C13] | AWS engineer |
| Module integrity rests on the image measurement alone | [B5] | AWS engineer |
| A configuration with unused drivers | [B12] | AWS engineer |
| No kernel address randomization | [C1] [B4] | Measured |
| A kernel that stopped receiving fixes in 2022 | §10 | Measured |
| The clock is not disciplined: third parties measure "0.5 to 0.9 seconds per day" and "up to 6 seconds in a single week" | [T5] [T8] | Third party |

## 9. Holes AWS closed

| When | Problem | Fix | Source |
| --- | --- | --- | --- |
| 2020-07 | Parent and enclave could share a physical core | The parent driver requires full cores: "Check if the CPU siblings are included in the NE CPU pool" | [K10] |
| 2021-03 to 2021-10 | "a brand new enclave has zero entropy"; `getrandom` blocked forever | The NSM driver registers a hardware RNG; shipped with CLI 1.2.0 | [C9] |
| 2021-12 | Enclave memory setup hung on parent kernels 5.15 and later | Parent driver patch | [C13] |
| 2023-03 to 2024-11 | vsock stalls under load: "Known issue on our side" | "The fix for it was deployed quite some time ago" (hypervisor side), and the guest patch in the 6.6 kernel | [C8] [B2] |
| 2023-10 | A CBOR parser in the kernel driver | Removed before the driver was merged upstream | [K9] |
| 2024-07 | Off-by-one in `init`'s cgroup code, reported by Trail of Bits | Fixed | [B9] |
| 2024-06 to 2024-07 | "we provide pre-built linuxkit versions without clear guidance where these binaries come from" | Reproducible Nix builds of kernel, `nsm.ko`, `init`, `linuxkit` | [B13] |
| 2025-10 to 2026-02 | A kernel warning on every boot | "deployed a fix to Nitro ... There is no change in either the enclave kernel or the cli." | [C14] |

Two of these were fixed in the hypervisor, not the guest. Inference: AWS keeps the old guest
kernel working by changing the hypervisor, which also means the hypervisor is tested against
that kernel first.

## 10. Why the shipped kernel is frozen, and what that exposes

| Date | Statement | Source |
| --- | --- | --- |
| 2021-12 | "Currently we don't offer support for kernel 5.14 or later in either the parent VM or the enclave VM" | [C13] |
| 2022-02 | Last kernel update: "latest available v4.14 kernel version - 4.14.256-209.484.amzn2" | [C2] |
| 2023-05 | A community update to 4.14.314 was declined: "we are required by our Open Source org to provide the source files directly for compliance reasons" | [B14] |
| 2024-01 | "This is on our radar ... Although there is no certain date" | [B7] |
| 2024-07 | "We are currently working on a reproducible build environment for the Linux kernel that will combine an update to the kernel binary with the ability for everyone to bit for bot reason about how we reached the artifact." | [C15] |
| 2024-07 | 6.6 is built, but "A release of the CLI including the new kernel binaries is still pending some additional testing and preparation, and unfortunately I can not share a firm timeline" | [B7] |
| 2025-02 | Bootstrap v6.6.79: its last commit | [B6] |
| 2025-08 to 2026-07 | "Update kernel to 6.12 LTS and drop NSM patch?": no AWS reply | [B8] |
| 2026-02 | A real enclave still boots `4.14.256-209.484.amzn2 ... Jan 11 2022` | [Q2] |
| 2026-11 | CLI v1.5.3 ships the same blob | [C1] |

No statement explains the gap. The only testing AWS has described for a new kernel is the CLI's
test suite and a hello-world boot on both architectures [B13].

Exposure:

| Fact | Source |
| --- | --- |
| Upstream 4.14: "This is the LAST 4.14.y kernel to be released. It is now officially end-of-life." (January 2024) | [E1] |
| Amazon Linux 2 support ended 2026-06-30; its 4.14 kernel still receives advisories (4.14.355, 2026-11-17) | [E2] |
| Between the blob's build and that advisory: 99 Amazon Linux 2 kernel advisories, 1026 distinct CVE ids (our count of the advisory index) | [E2] |
| CVE-2026-23086, vsock: "The same thing would happen in the guest with a malicious host, since virtio transports share the same code base." Amazon Linux 2: "No Fix Planned" | [E3] |
| CVE-2026-23069, vsock: "If the peer shrinks its advertised buffer (peer_buf_alloc) while bytes are in flight, the subtraction can underflow". Amazon Linux 2: "No Fix Planned" | [E3] |
| Several further vsock CVEs affecting 4.14-era code: "Pending Fix" | [E3] |
| An academic group, 2025: "the official Nitro CLI still builds all enclave images with Linux kernel version 4.14 ... we experienced incompatibilities with current libc versions" | [E4] |
| AWS has made no public statement on the blob's patch status. No security advisory exists on the CLI or bootstrap repositories | [E5] |

Which packet fields the hypervisor passes from parent to enclave unchanged is not documented, so
"reachable by the parent" for a given CVE is inference.

AWS's 6.6.79 kernel is also behind: it predates every 6.6.y fix after February 2025. Fortanix,
which forks the bootstrap, updates it themselves ("Update kernel to v6.6.161") [T9].

## 11. Where AWS is going

CLI pull request 755, opened 2026-06-26 by AWS, open [C6]:

| Statement | Meaning |
| --- | --- |
| "Makes the Amazon Linux kernel the default for `build-enclave`, fetched on demand from the AL2023 repositories." | AWS stops shipping an enclave kernel |
| `--legacy-kernel`: "opt back into the bundled static blob; deprecated, with removal in v3.0.0" | The 4.14 blob is to be removed |
| Required options: `CONFIG_NSM`, `CONFIG_VIRTIO_VSOCKETS`, `CONFIG_VIRTIO_MMIO`, `CONFIG_VIRTIO_MMIO_CMDLINE_DEVICES`; built in or as modules | AWS's own statement of the minimum |
| `MIN_KERNEL_VERSION = "6.12.0"`. A reviewer asked why; no answer | 6.12 is AWS's floor |
| aarch64: "the generic Amazon Linux kernel ships as an EFI zboot ... whereas the enclave VMM expects a raw arm64 Image" | The loader still wants a raw `Image`. The diff does not touch `text_offset` (not established, N4) |
| Bootstrap PR 52: `init` loads a list of modules, "allows to use a wider range of kernels" | The general-purpose distribution kernel replaces the microVM one |

Inference: AWS's answer to "the kernel is stale" is to stop owning a kernel and use the
distribution's maintained one. It is the same idea as in 2020 (reuse Amazon Linux), moved from a
frozen binary to a package feed.

Amazon Linux's microVM configurations over time, against the enclave's (measured, [C1] [B4] [FC2]):

| Option | Enclave 4.14 | Enclave 6.6 | AL microVM 5.10 | AL microVM 6.1 | AL microVM 6.18 |
| --- | --- | --- | --- | --- | --- |
| `MODULES` | on | on | off | off | on |
| `DEVMEM` | on | on | off | off | x86 on, arm off |
| `KPROBES` | on | on | off | off | off |
| `RANDOMIZE_BASE` x86_64 | off | off | on | on | on |
| `RANDOMIZE_BASE` aarch64 | off | off | **off** | **off** | **off** |
| `HARDENED_USERCOPY` | off | off | on | on | on |
| `SLAB_FREELIST_RANDOM`, `SHUFFLE_PAGE_ALLOCATOR` | off | off | on | on | on |
| `HW_RANDOM_VIRTIO` | on | on | on | on | on |
| `BPF_SYSCALL`, `USER_NS`, `DEBUG_FS`, `PROC_KCORE`, `HIBERNATION`, `MAGIC_SYSRQ`, `COREDUMP`, `IO_URING` (≥ 5.10), `IA32_EMULATION` | on | on | on | on | on |
| `PANIC_ON_OOPS`, lockdown, `INIT_ON_ALLOC`, `INIT_ON_FREE` | off | off | off | off | off |

The enclave's 6.6 configuration was migrated from the 4.14 one; it did not take the 5.10 or 6.1
microVM posture. Those newer configurations are the best evidence of what Amazon's kernel team
considers right for a microVM guest today. They run under Firecracker, not the enclave loader.

### 11.1 Choosing a baseline

Four starting points exist for an enclave kernel configuration. A and B share one ancestor: the
4.14 microVM configuration that `nitro-cli` ships (§4).

| | Option | What it is | For | Against |
| --- | --- | --- | --- | --- |
| A | AWS's enclave configuration | The shipped 4.14 file, migrated to 6.6 by the enclave team in 2024 [B10] | The only configuration AWS has booted in an enclave | Not updated since 2025-02. Did not take any of B's changes. AWS engineers call it larger than needed [B12] |
| B | Amazon Linux's microVM configuration, 5.10 / 6.1 / 6.18 | The same file as the Amazon Linux kernel team has evolved it for Firecracker [FC2] | Maintained. Shows what Amazon's kernel team now considers right for a microVM guest | Written for Amazon Linux's patched source: "We do not guarantee that using these configurations to build upstream kernels, will work" [FC3]. Evolved for Firecracker, which gained PCI, ACPI boot, persistent memory and snapshots. Never publicly booted in an enclave |
| C | Amazon Linux 2023's kernel package | What AWS's open pull request makes the default [C6] | AWS patches it and will test enclaves against it | A general distribution kernel with modules. We cannot rebuild it, so a PCR would rest on Amazon's binary. Not merged |
| D | A minimal configuration from nothing | `allnoconfig` plus a reviewed list, as Enclavia does [T5] | Smallest attack surface | Furthest from anything AWS tested. Enclavia's first version failed only on hardware |

What B changed relative to A, measured on the options both 6.1 and 6.18 agree on, against
AWS's 6.6 file [B4] [FC2]:

| Direction | Options | Nature |
| --- | --- | --- |
| B turned **on**, security | `HARDENED_USERCOPY`, `SLAB_FREELIST_RANDOM`, `SHUFFLE_PAGE_ALLOCATOR`, `SECURITY_LANDLOCK`; x86_64 `RANDOMIZE_BASE`, `RANDOMIZE_MEMORY`, `SCHED_STACK_END_CHECK` | Exploit mitigation |
| B turned **off**, security | `MODULES` and everything under it (5.10, 6.1), `KPROBES`, `DEVMEM` (aarch64; x86_64 in 5.10, 6.1), `LEGACY_TIOCSTI` | Attack surface |
| B turned **off**, unused | Media, V4L2, I2C; ACPI battery, AC, button, fan, thermal; HID and keyboard input; `UEVENT_HELPER` (the kernel running `/sbin/hotplug`); kernel self-test menu; debug options of ext4, JBD2, SCSI, firmware loader | Dead code |
| B turned **on**, Firecracker features | PCI: `PCI_MSI`, `VIRTIO_PCI`, `PCIEPORTBUS`, `HOTPLUG_PCI`; persistent memory and DAX; `VIRTIO_MEM`; `PTP_1588_CLOCK_VMCLOCK`, `SYSGENID` (snapshots); watchdog; XFS, FUSE; MPTCP, nftables, VXLAN, GENEVE; DAMON, PSI; `HW_RANDOM_INTEL`, `HW_RANDOM_AMD`; x86_64 `PVH`; aarch64 kexec, memory hotplug, 48-bit address space | Devices and features a Nitro enclave does not have |
| B turned **off**, needed by Nitro | x86_64 `VIRTIO_MMIO_CMDLINE_DEVICES`, `X86_MPPARSE` (Firecracker moved to ACPI discovery [FC3]) | Would not boot in an enclave (§6) |
| A has, B does not | `DYNAMIC_DEBUG` (the one option the enclave team added, §4); `VSOCKETS_LOOPBACK`, `VSOCKETS_DIAG`; x86_64 `X86_KERNEL_IBT`; `INIT_STACK_ALL_ZERO`; x86_64 `SECURITY_YAMA` | A is the stricter or the enclave-specific one |

B cannot be used as it stands: its last two "off" rows remove what Nitro needs, and most of
what it adds serves hardware an enclave does not have. Its security rows, though, are the
record of how the authors of the enclave's configuration changed their minds after 2020.

Decision, 2026-11-25 (05d): **A, moved in the direction B took.** Start from A. Adopt B's
security rows and its removals of unused code. Do not adopt B's Firecracker features. Never
adopt a B change that removes something Nitro needs. Keep A where A is stricter.

## 12. Entropy

| Fact | Source |
| --- | --- |
| The NSM "has 3 main functions: 1) Provide attestation reports 2) Modify PCR state 3) Provide entropy" | [L2] |
| The driver registers `nsm-hwrng`, quality 1000, at probe | [L3] |
| The hwrng core makes a new RNG current when its quality is higher; a driver that sets none counts as 1024 | [L4] |
| `virtio_rng`, `smccc_trng`, `cn10k_rng` set none. AWS's 6.6 configuration builds all three on aarch64 and the first on x86_64 | [L5] [B4] |
| Real x86_64 enclave, 4.14: `random: crng init done` about 4 ms after `nsm.ko` loads | [T7] |
| Trail of Bits: check that `rng_current` is `nsm-hwrng`; use `getrandom`, not NSM `GetRandom`; kernel newer than 5.17.12 | [A2] |
| Turnkey removes every other hwrng and powers off if `rng_current` is not `nsm-hwrng`. Open change: "a stuck NSM passed. The CRNG could also become ready from the CPU RNG before NSM output reached it." | [T1] |

AWS's design intent: the NSM is the enclave's entropy source, delivered through the kernel's
hwrng mechanism [C9]. Whether the hypervisor also exposes another RNG device is not established (N5).

## 13. Time

| Fact | Source | Kind |
| --- | --- | --- |
| "The time is automatically sync'ed via the KVM clock, there is no need to provide this via an external service." | [C10] | AWS engineer |
| `/dev/ptp0` "can be used to synchronize the enclave's clock"; a user: only in some regions | [C11] | AWS engineer, third party |
| x86_64: "clocksource: Switched to clocksource kvm-clock" | [T7] | Third party |
| aarch64: "Without the PL031 driver the enclave boots at 1970" | [T5] | Third party |
| Measured drift: "0.5 to 0.9 seconds per day"; "up to 6 seconds in a single week. There is no syncing mechanism out of the box" | [T5] [T8] | Third party |
| "An attacker who can control an enclave's time could perform rollback and replay attacks." Root can write the TSC through `/dev/cpu/*/msr` | [A2] | Third party |
| An audit finding: a clock-source check that only warned. Fix: fail initialization | [A3] | Third party |

**Project decision, 2026-12-01:** accept the elapsed-time counter under the trusted
AWS Nitro hypervisor model; either x86 `tsc` or `kvm-clock` is allowed. The clock
class obtains wall time from periodic authenticated external quorum rounds and
uses the counter between them. The reports above remain evidence with their
original scope; this decision is not a newly measured accuracy bound. See
[kernel I10](../remote-signer/05d-nitro-kernel.md#clock-policy) and
[clock policy](../remote-signer/08-clock.md#nitro-elapsed-time-decision).

## 14. vsock

### The deadlock and AWS's patch

| Fact | Source |
| --- | --- |
| Both ends are virtio-vsock guests. Each stops receiving when its queue of pending replies is full; with both full, "We're now in a deadlock." | [V1] |
| AWS: "Reproducible especially when one of the vsock directions is overloaded while other one is relatively unused." | [C8] |
| The patch removes the pushback. In AWS's 6.6 kernel only; never in the shipped 4.14 | [V1] [B2] |
| Its author opened, in 2023, a still-open AWS issue: "After a lot of vsock traffic, an enclave may run out of memory and start killing processes." | [C15] |
| Posted upstream three times (2024-11 to 2025-04). Not merged | [V2] |
| Maintainer: "queued_replies puts a bound on the amount of tx packets that can be queued in memory so the other side cannot consume unlimited memory." Credits "are about socket buffer space, not about virtqueue space" | [V3] |
| Stated attack: a peer "can flood the VM with requests like VIRTIO_VSOCK_OP_REQUEST (even for example with a random port that is not open) that require a response", and "it easily causes a consumption of all the memory on the other peer" | [V4] |
| The author: "Either we are no longer lossless or we effectively allow unbounded memory usage." | [V6] |
| Still in mainline and in 6.12.119 | [V5] |
| Turnkey, StageX and Enclavia ship without the patch | [T1] [T2] [T5] |

| | Without the patch | With the patch |
| --- | --- | --- |
| Failure | Deadlock under load in both directions | Guest memory exhaustion by a peer that sends requests and reads no replies |
| Trigger | Ordinary heavy traffic | The parent, deliberately |
| Result | The enclave stops answering | Out of memory, panic, enclave exit |
| Confidentiality, integrity | Unaffected | Unaffected |

Both are losses of availability, and the parent can already stop the enclave. Carrying the
patch follows AWS's own 6.6 kernel. It was rejected upstream, so it must be re-ported and
re-read at every kernel update.

### Large packets on newer kernels

| Fact | Source | Kind |
| --- | --- | --- |
| Upstream commit `6693731487a8` (2025-08): virtio-vsock sends packets above about 32 KiB as multi-page buffers | [V7] | — |
| "The Nitro hypervisor does not correctly reassemble these multi-descriptor TX packets, causing silent data corruption on large payloads." Seen with a 6.18 **parent**; fixed in their software by writing less than 32 KiB at a time | [T1] | Third party |
| The commit is in 6.12.y as `69c5bf306115`, since 2026-01-30. **6.12.119 has it** | [V7] | Measured |
| AWS's enclave kernels (4.14, 6.6.79) do not have it | — | Measured |

Our [hardware run](nitro-kernel-hardware-results.md) did not reproduce corruption on c6i,
c7g or c8g with this commit: 16 KiB through 4 MiB, both directions, repeated raw writes.
N13 records the bounded result; other hypervisor/platform combinations remain unqualified.
The third-party report still illustrates §6's point: AWS tests its own kernels.

## 15. Measurement

| Fact | Source |
| --- | --- |
| `PCR0 = sha384(0^48 ‖ sha384(kernel ‖ cmdline ‖ ramdisk[..] ‖ flags))` | [F2] |
| `PCR1 = sha384(0^48 ‖ sha384(kernel ‖ cmdline ‖ ramdisk[0]))` | [F2] |
| `PCR2 = sha384(0^48 ‖ sha384(ramdisk[1..]))` | [F2] |
| "PCR1 ... contains the Linux kernel, nsm.ko file and init binary" | [G1] |
| Section headers are not hashed. The metadata section, which holds the kernel configuration, is in no PCR | [A1] [F4] |
| Since 2026-06 the EIF header has `PCIE*` flags, measured in PCR0 when set | [F3] |
| "Check PCR-1 and PCR-2 in addition to PCR-0"; an audit rated a PCR0-only key policy a finding | [A1] [A3] |
| Debug mode gives "PCR values made up entirely of zeroes" | [D2] |

AWS's design ties the kernel's integrity to this measurement (§7, module signing). A verifier
sees a hash, not a configuration. Only a reproducible build connects the two, which is why AWS
moved to one in 2024 [C15].

## 16. Others who replaced the kernel

| Project | What they built | What failed, in their words | What they learned |
| --- | --- | --- | --- |
| Alexander Graf (AWS engineer), 2023 | Upstream stable 5.10 plus the NSM patch, reproducibly, with Nix | — | The basis of AWS's 6.6 build [G1] [B13] |
| Fortanix | AWS's bootstrap, forked; adds storage options | — | Updates 6.6.y themselves: AWS's stopped at 6.6.79 [T9] |
| Marlin Oyster | AWS's bootstrap at an older commit (6.6.38, before the vsock patch), with patches | None reported | — [T3] |
| monzo `aws-nitro-util` | Caller's kernel | "we did not manage to boot a nitro enclave with the `linux_6_8` kernel package"; "The enclave hangs at boot, suggesting it does not even get to initialising the console" | Six options were missing, among them `VIRTIO_MMIO_CMDLINE_DEVICES`. aarch64: "haven't managed to make it work on arm64 yet" [T4] [B7] |
| A user, 5.16, 2022 | Custom kernel | No console; then "an initramfs decompression error" that QEMU did not show | "The missing config option was `CONFIG_VIRTIO_MMIO_CMDLINE_DEVICES`." Gave up: "go with the bzImage.config options for now" [C4] |
| StageX `linux-nitro` | 6.x to 7.x, x86_64 | "Newer versions don't work"; "versions 6.x all the way up to 6.10 have issues"; the build script "calls `make defconfig` which completely overwrites" the intended configuration | Tested "in both qemu and actual nitro hardware" [T2] |
| Turnkey QOS | 7.3.1, x86_64, NSM built in, KSPP hardening, lockdown | Ran StageX's 5.19 kernel until a CVE forced a change: "we've been putting this maintenance off for a while!". vsock corruption above 32 KiB with a new parent kernel. An entropy check that "a stuck NSM passed" | Rejected 6.18 LTS and 7.2; not applied: `nosmt`, `RANDSTRUCT`, IOMMU, LSM policy, each with a reason. "Needs a boot on real Nitro hardware before release." The inherited configuration: "unclear how much review it has seen" [T1] |
| Enclavia | 7.1.5, both architectures, `allnoconfig` plus a seed, no modules | x86_64 on hardware: "Initramfs unpacking failed: uncompression error" from 2 MiB alignment. aarch64: "boots at 1970" without PL031 | "'base boots' does not generalize." "QEMU is unaffected, which is why CI passed." Pointer authentication "is off in the enclave"; BTI present on Graviton4, absent on Graviton3 [T5] |
| Evervault | AWS's kernel | "large clock drifts in nitro enclaves, up to 6 seconds in a single week" | Syncs time itself [T8] |
| Debian | Enabled `NSM`, `NITRO_ENCLAVES` in its cloud kernel | No enclave boot reported; its configuration lacks `VIRTIO_MMIO_CMDLINE_DEVICES` | — [T10] |

Lessons, each from at least one report above:

1. QEMU shows little. Two independent builders passed QEMU and failed on Nitro.
2. Keep AWS's header geometry. The loader was validated against one kernel.
3. x86_64 needs `VIRTIO_MMIO_CMDLINE_DEVICES`; aarch64 needs the device tree, the PL031 RTC and the 8250 device-tree console.
4. Following AWS's source is not patching: AWS's own 6.6 kernel is as abandoned as the blob.
5. A newer kernel brings new code facing the hypervisor that the hypervisor was not tested with.
6. An inherited configuration nobody reviewed is a liability; so is a configuration nobody else has booted.
7. Selecting `nsm-hwrng` does not prove the pool was seeded from it.
8. The clock drifts.
9. `init` must be static.
10. A short-lived kernel series needs constant updates; a longterm series still needs every point release.

## 17. Origin of the hashes in this branch

The branch was written by an AI coding agent. Each pinned value was checked independently on 2026-11-25.

| Value | Check | Result |
| --- | --- | --- |
| `LINUX_SHA256` | kernel.org `sha256sums.asc`, line `linux-6.12.119.tar.xz` | Equal |
| `LINUX_SIGNATURE_SHA256` | SHA-256 of `linux-6.12.119.tar.sign` from kernel.org | Equal |
| Tarball authenticity | `sqv` verifies the release signature in the build; the build fails otherwise | Passes in CI |
| `gregkh.asc` | One certificate, fingerprint `647F28654894E3BD457199BE38DBBDC86092693E`, as on kernel.org [L12] | Equal |
| Four AWS configuration and command-line checksums | SHA-256 of the files in a fresh clone at `f718dea6` | Equal |
| Original vsock patch hash in our patch header | SHA-256 of AWS's patch at `f718dea6` | Equal |
| Kernel hashes in the README | Built by GitHub's x86_64 and arm64 runners, run 45342751892 | Equal, also across build architectures |
| Node and Debian image digests | `check-updates.py --images` in CI, 2026-11-24 | Equal then; the Node tags were re-published the next day |

None was invented.

## Not established

| # | Question | Hardware status / remaining work |
| --- | --- | --- |
| N1 | Does AWS support a custom enclave kernel? | Ask AWS |
| N2 | KASLR under the x86_64 enclave loader (§6.1) | Settled for c6i.xlarge/6.12.119: two normal boots, `_text` ffffffffa5000000 → ffffffff99000000; physical code also differs. [Evidence](nitro-hardware/2026-11-25/x86/evidence/custom-2/kernel.json) |
| N3 | aarch64: whether a KASLR seed is available. A third party boots with it enabled; whether it is active is not reported (§6.1) | Settled for c7g/c8g: both normal boot logs explicitly say KASLR enabled. [G3](nitro-hardware/2026-11-25/g3/evidence/custom-1/kmsg.json), [G4](nitro-hardware/2026-11-25/g4/evidence/custom-1/kmsg.json) |
| N4 | Is the 2 MiB `text_offset` still required? Enclavia and AWS PR 755 do not mention it | Settled for c7g/c8g: zero-offset comparison boots, reaches Probe ready and verifies attestation. [G3](nitro-hardware/2026-11-25/g3/evidence/offset-zero-1/boot.json), [G4](nitro-hardware/2026-11-25/g4/evidence/offset-zero-1/boot.json). Build policy unchanged; other loaders untested |
| N5 | Does the hypervisor expose virtio-rng, SMCCC TRNG, or RDRAND/RDSEED to the enclave? | Partly settled: x86 CPU flags rdrand/rdseed and ARM rng exposed; selected hwrng nsm-hwrng, available nsm-hwrng none; early crng and nonblocking getrandom. Initial seed source, virtio-rng and SMCCC exposure remain unestablished because their drivers are disabled. [Kernel state/limits](nitro-kernel-hardware-results.md#findings-failures-and-limits) |
| N6 | Clock sources on aarch64; `/dev/ptp0` on either architecture | Settled for tested hosts: ARM arch_sys_counter only, PL031 sets 2026 date, no ptp0. x86 tsc selected, kvm-clock available, ptp0 present (stock selects kvm-clock). [Per-host evidence](nitro-kernel-hardware-results.md#per-host-checks). No 24-hour drift result |
| N7 | Does a current kernel without the vsock patch still deadlock? AWS says a hypervisor fix was deployed | Not tested: unpatched kernel explicitly outside this qualification |
| N8 | Memory growth of the patched kernel under a flooding peer | Partly settled: 30-second, 64-worker closed-port floods show bounded MemAvailable traces and recovery on all hosts. Ordinary parent sockets still allow the parent kernel to consume virtqueue replies; fully hostile-kernel memory growth remains open. [Traces and counts](nitro-kernel-hardware-results.md#per-host-checks) |
| N9 | What the `PCIE*` EIF flags change for the guest | AWS documentation |
| N10 | Why AWS's 6.6 kernel never shipped | Ask AWS |
| N11 | NSM fix `937cd823bb2c` is in mainline and not in 6.12.119; the other five NSM fixes of 2026 are [L13] | Read it against 6.12.119 |
| N12 | Trail of Bits' QOS review (2025), the full NCC Group report and the SysTEX 2026 cache side-channel paper were not read in full | Obtain |
| N13 | Does an enclave kernel with the nonlinear-SKB change corrupt large vsock packets? | Not reproduced on c6i/c7g/c8g with 6.12.119: 480 custom + 480 stock cases, 16 KiB/64 KiB/1 MiB/4 MiB, both directions, HTTP and raw AF_VSOCK; raw first send reaches 4 MiB. [Evidence](nitro-kernel-hardware-results.md#per-host-checks). Bounded result, not a guarantee for every Nitro platform |
| N14 | Why 4.14, why `panic=30`, why 8 MiB, why virtio-mmio | Ask AWS |
| N15 | Which vsock header fields the hypervisor forwards from the parent unchanged | Ask AWS |
| N16 | How Amazon Linux 2023's 6.12 kernel is configured, and whether it carries the vsock patch | Read the package when PR 755 merges |

## Sources

Fetched 2026-11-25. Repositories at the commit given. LKML messages were read from the
`lkml.iu.edu` mirror (lore and patchwork refused automated access for some), so replies sent to
other lists may be missing.

AWS documentation

- [D1] <https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave.html>
- [D2] <https://docs.aws.amazon.com/enclaves/latest/user/set-up-attestation.html>
- [D3] <https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave-concepts.html>
- [D4] <https://docs.aws.amazon.com/enclaves/latest/user/cmd-nitro-run-enclave.html>
- [D6] <https://docs.aws.amazon.com/enclaves/latest/user/security.html>
- [D8] <https://aws.amazon.com/blogs/security/confidential-computing-an-aws-perspective/>
- [D9] <https://docs.aws.amazon.com/whitepapers/latest/security-design-of-aws-nitro-system/the-ec2-approach-to-preventing-side-channels.html>

`aws/aws-nitro-enclaves-cli` at `536dca352e130e23bb39b6227753c91ad702048d` (v1.5.3)

- [C1] `blobs/`: kernel version strings, `*.config`, `cmdline`, `nsm.ko`
- [C2] Commit `9ba2468fa96813e83e8dd222d4b25d4e1a8070ad`; `git log -- blobs`
- [C3] `README.md`; issue 257
- [C4] Issue 343
- [C6] Pull request 755; `aws-nitro-enclaves-sdk-bootstrap` pull request 52
- [C8] Issue 464
- [C9] `aws/aws-nitro-enclaves-sdk-c` issue 41; `aws-nitro-enclaves-sdk-bootstrap` issue 15 and pull request 9
- [C10] `aws/aws-nitro-enclaves-nsm-api` issue 15
- [C11] Issue 500
- [C12] `git log -p -- blobs/x86_64/cmdline blobs/aarch64/cmdline` (commits `f701ec1`, `ce07484`)
- [C13] Issue 333
- [C14] Issue 719
- [C15] Issue 550

`aws/aws-nitro-enclaves-sdk-bootstrap` at `f718dea60a9d9bb8b8682fd852ad793912f3c5db`

- [B1] `README.md`
- [B2] `kernel/kernel.nix`
- [B4] `kernel/microvm-kernel-config-{x86_64,aarch64}`, `kernel/cmdline/`
- [B5] Issue 31; commit `7614f19963e4e956493b3260fda4d62834bb281c`
- [B6] Releases; `git log`
- [B7] Issue 26
- [B8] Issues 42, 46, 48, 50
- [B9] `init/init.c` and its history (`2f2b77c`, `203242d`, `3f79674`)
- [B10] History of the configuration: `f10425a` (2020-11), `ed24913` (2022-02), `2f83f64` (2024-07)
- [B11] Issue 49
- [B12] Pull request 29, review comments
- [B13] Pull requests 28, 29, 30, 32; commit `2f83f643ae78b77b4383de955b53f6faa7e8b81b`
- [B14] Pull request 22

`aws/aws-nitro-enclaves-image-format` at `5bf1c75115160429a9e1a7575336f77e5808c79a`

- [F1] `README.md`: sections, kernel format, ramdisks
- [F2] `README.md`: PCR formulas; `src/utils/mod.rs`, `src/defs/eif_hasher.rs`
- [F3] `README.md`: header flags
- [F4] `README.md`: metadata section

`firecracker-microvm/firecracker` at `454a9e84e7075faf1f8e58914c993ec52e87d57c`

- [FC1] `resources/microvm-kernel-config` at `a68ce30` (2020-04)
- [FC2] `resources/guest_configs/microvm-kernel-ci-*-4.14.config` at `4600bfe` (2024-08); `-5.10`, `-6.1`, `-6.18` at HEAD
- [FC3] `docs/kernel-policy.md`
- [FC4] Commit `f96ef9d30`
- [FC5] `resources/guest_configs/DISCLAIMER.md`
- [FC6] `docs/design.md`
- [FC7] Commit `017a3033c8`
- [FC8] Commit `fbfc6ac4042b68dee60e838a363dead4261f28af`

AWS engineers, other

- [G1] `agraf/nitro-enclave-kernel`, `README.md`

Linux kernel mailing list (`https://lkml.iu.edu/hypermail/linux/kernel/<id>.html`)

- [K1] `2004.2/10565` (Paraschiv)
- [K2] `2004.2/11105` (Graf); `2004.2/11122` (Bonzini)
- [K3] `2004.3/00555` (Graf)
- [K4] `2004.3/01134` (Graf)
- [K5] `2004.3/04756`, `2004.3/04661` (Graf)
- [K6] `2004.3/07973`, `2004.3/07997`, `2004.3/08045` (Graf)
- [K7] `2309.3/06668`, `2309.3/07325` (Graf)
- [K8] `2310.1/01827` (Graf)
- [K9] `2310.1/02354` (Graf), `2310.1/02401` (Kroah-Hartman), `2310.1/03342`, `2310.1/04996`, `2310.1/05089` (Eftime)
- [K10] `2007.0/04876` (Paraschiv)

Linux, tag `v6.12` or `v6.12.119`

- [L1] `Documentation/virt/ne_overview.rst`
- [L2] `drivers/misc/nsm.c`, `drivers/misc/Kconfig`, `include/uapi/linux/virtio_ids.h`; commit `b9873755a6c8`
- [L3] `drivers/misc/nsm.c`: `.name = "nsm-hwrng"`, `.quality = 1000`
- [L4] `drivers/char/hw_random/core.c`
- [L5] `drivers/char/hw_random/{virtio-rng,arm_smccc_trng,cn10k-rng}.c`
- [L9] `arch/arm64/kernel/pi/kaslr_early.c`, `arch/arm64/kernel/kaslr.c`
- [L12] <https://www.kernel.org/signature.html>
- [L13] History of `drivers/misc/nsm.c` at `v6.12.119` and on mainline
- [L14] `arch/x86/boot/compressed/kaslr.c`

vsock

- [V1] AWS patch: `kernel/0001-vsock-virtio-Remove-queued_replies-pushback-logic.patch` at [B2]'s commit
- [V2] <https://patchwork.kernel.org/project/netdevbpf/patch/20241115103016.86461-1-graf@amazon.com/> ; `.../20250401201349.23867-1-graf@amazon.com/` ; `.../20250402150646.42855-1-graf@amazon.com/`
- [V3] <https://patchwork.kernel.org/comment/26321991/>
- [V4] <https://patchwork.kernel.org/comment/26323100/>
- [V5] `net/vmw_vsock/virtio_transport.c` on mainline and at `v6.12.119`
- [V6] <https://patchwork.kernel.org/comment/26324250/>
- [V7] Mainline commit `6693731487a8`; `v6.12.119` history of `net/vmw_vsock/virtio_transport_common.c`, commit `69c5bf306115`

Exposure

- [E1] <https://lkml.iu.edu/2401.1/03288.html>
- [E2] <https://aws.amazon.com/amazon-linux-2/faqs/> ; <https://alas.aws.amazon.com/AL2/ALAS2-2026-4124.html> ; <https://alas.aws.amazon.com/alas2.html>
- [E3] Kernel CVE records (`git.kernel.org/pub/scm/linux/security/vulns.git`); status at `https://explore.alas.aws.amazon.com/<CVE>.html`
- [E4] Lutsch et al., DaMoN 2025: <https://www-live.dfki.de/fileadmin/user_upload/import/16455_3736227.3736234.pdf>
- [E5] GitHub security advisories of the two repositories: none

Security analyses

- [A1] <https://blog.trailofbits.com/2024/02/16/a-few-notes-on-aws-nitro-enclaves-images-and-attestation/>
- [A2] <https://blog.trailofbits.com/2024/09/24/notes-on-aws-nitro-enclaves-attack-surface/>
- [A3] Trail of Bits, HyperLink AWS Nitro TEE review, 2026-03: `trailofbits/publications`, `reviews/2026-03-hyperlink-awsnitrotee-securityreview.pdf`

Third parties

- [T1] `tkhq/qos` at `db3281b4b8048b9a4e7a283b6865c4aa7d408fe5`: `src/images/linux_nitro/`, `docs/randomness.md`, `docs/kernel_hardening.md`; pull requests 661, 855, 857, 863, 865
- [T2] `stagex/stagex` (codeberg) at `f339acfe`: `packages/user/linux`; issue 555; pull request 586
- [T3] `marlinprotocol/oyster-monorepo` at `5842c883d2ebd33ec762f1ef42e8a1c5251eeac4`: `kernels/`
- [T4] `monzo/aws-nitro-util` at `b529ed6299a49ebe362d3cf618b21d6dac4a2e48`; pull requests 11, 18
- [T5] `EnclaviaIO/builder` at `06a5f943ff6fae1e8948d3e5e0b5de08542546b0`: `docs/kernel.md`, `nix/enclave-kernel.config`, `nix/enclave-kernel-aarch64.config`; pull requests 60, 76; `EnclaviaIO/nitro-timesync`
- [T7] Enclave console dump, x86_64, 4.14: `haqq-network/haqq` issue 80
- [T8] `evervault/enclaves` pull request 195
- [T9] `fortanix/aws-nitro-enclaves-sdk-bootstrap` pull request 3
- [T10] Debian bug 1095647

QEMU

- [Q1] `docs/system/i386/nitro-enclave.rst`; 9.2.0 release notes
- [Q2] `docs/system/nitro.rst`; 11.0.0 release notes; cover letter <https://patchew.org/QEMU/20260225144532.84673-1-graf@amazon.com>
- [Q3] <https://www.mail-archive.com/qemu-devel@nongnu.org/msg1082493.html>
