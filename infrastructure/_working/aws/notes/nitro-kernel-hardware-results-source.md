# Nitro kernel hardware qualification — 2026-11-25

Linux **6.12.119 booted unmodified on c6i, Graviton3 and Graviton4**, with AWS init,
Node 26.13.1, NSM, attestation and recipient-bound KMS release. No deviation was
removed. **Clock selection accepted 2026-12-01:** the maintainer revised I10 to
allow either x86 `tsc` or `kvm-clock` under the trusted Nitro hypervisor model.
The original selection failure is superseded by that [policy decision](../remote-signer/05d-nitro-kernel.md#clock-policy);
the recorded observations are unchanged. This is a probe qualification,
not production-signer approval.

This report keeps the methodology, test cases, outcomes, failures and build
identities. Raw command captures and test logs are not part of the retained report.

## Inputs and procedure

| Input | Recorded value |
| --- | --- |
| AWS | Profile `lodestar-stage`; account `304817156294`; `us-east-2`, AZ `us-east-2a`; caller identity checked before mutation |
| Worktree base | `b863d591a52cce07cda82cb622e6ba576871461b`; branch `test/nitro-kernel-hardware` |
| Kernel CI | [Run 45577882117](https://github.com/ChainSafe/high-availability-validator/actions/runs/45577882117); merge-test checkout `80a491bf7801a2ed8f37c4d06ea5d99d281544ce`, PR head `442570d67cdc3afaf7653e566b1f723c920c5273` |
| Kernel inputs | Linux 6.12.119; GCC 14.2.0; binutils 2.44; `SOURCE_DATE_EPOCH=1795392000`; Debian snapshot `20261124T000000Z`. Source signature and independent kernel rebuilds checked by the CI run; exact source/toolchain digests below |
| Probe source | `b1ed5e16008242c4dfdef4e46c4a0ed9aa7e4037`, tools `6a8603b8ca55bec742c714a999362060c2895a26`. x86's original source label was stale: a later extraction replaced its source before the successful build |
| Runtime | `node:26.13.1-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9` |
| AWS static init | Bootstrap `f718dea60a9d9bb8b8682fd852ad793912f3c5db`; statically compiled for each architecture |
| EIF builder | Image-format `5bf1c75115160429a9e1a7575336f77e5808c79a`; Rust 1.94.1; committed Cargo lock SHA-256 `f58b2a53cde38b180667573161564d08afa86bea4b512ece0fb5eadc90d0a2ea` |
| Control | Stock nitro-cli 1.5.3 kernel `4.14.256-209.484.amzn2`; same rootfs/init/custom-artifact command line, **plus stock `nsm.ko`**, required for stock NSM. Custom bootstrap has no module |
| Assembly | [Repeatable scripts](../../enclave/test/README.md); explicit two-ramdisk `eif_build`; byte-preserved artifact command line; `describe-eif` PCR0/1/2 comparison; two assemblies of identical inputs yielded identical EIFs |
| Workloads | Control first; custom normal mode; 16 KiB, 64 KiB, 1 MiB, 4 MiB × 10 repetitions × upload/download × HTTP/raw vsock = **160 cases per image, 960 total**. Raw helper bypasses native bridge's 16 KiB writes; actual single 4 MiB sends recorded |
| Pressure | 64 connections/workers, 30 seconds, bidirectional traffic, stopped readers, resets/reconnects; five recovery pairs. Separate 30-second closed-port flood with MemAvailable sampling |
| Comparisons | Second custom normal boot; SIGKILL forwarder; environment-only changed image; debug image with zero PCRs; ARM header word reset from 2 MiB to 0 (equivalent to skipping build.sh's final adjustment) |
| Source restrictions | Tracked `nitro.config`, `required.config`, build.sh and command line unchanged. Only probe application code changed; no main signer/clock implementation change |

Recorded build input digests:

| Input | SHA-256 / image digest |
| --- | --- |
| Linux source archive | `143b287965acb9e270095b95894e59e2eba306d7e1f6b260d4ba74fca70c0333` |
| Linux source signature | `b970487aa431c35efb3d3eab3c5cc59f64c033ee9ced59113fc29447ad140665` |
| Kernel build Debian image | `debian@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0` |

| Custom image inputs | Init SHA-256 | Cmdline SHA-256 | Exported rootfs SHA-256 |
| --- | --- | --- | --- |
| x86 | `cfbdb931debc32c67b5a4ec90da97310e3576d261c76a98fb82486937e251011` | `10e182738c73d88854c480aa22032474cfc9e82443d39ce92bf5fa1684fee68d` | `c96dbaf2e4f5019f44de3b6a8b9ea0a8f42bb8e89e9396b4f16dd5cfc21902f9` |
| g3 | `e1619722ea0a65ffecd885b79d2926e7d267828fd45cc00a5e10d2c859cd8a4b` | `b2863fac918fe57e9083ef434e8ac09a01ab97673f3d14c0afc1c017758ceb44` | `ef1643a824b1b92e76ebb56639cd29d6ea0f243b4d0df3bcd528c88ec1d9274e` |
| g4 | `e1619722ea0a65ffecd885b79d2926e7d267828fd45cc00a5e10d2c859cd8a4b` | `b2863fac918fe57e9083ef434e8ac09a01ab97673f3d14c0afc1c017758ceb44` | `27ea928fc5cc1409f2054b6ad7138cc9b8b14e9dcfc97b37fbbc80f9e3bded0a` |

Hardware ran in parallel under the user's later authorization. No validator keys,
production bundles, signed validator messages, ingress rules or SSH keys were used.
All KMS plaintext was an 83-byte public diagnostic string; recipient private keys
stayed inside the enclave; temporary key files were removed after use.

## Hosts and images

All hosts: 4 vCPUs, 8 GiB RAM, 32 GiB encrypted gp3; allocator and enclave **2 vCPUs,
4096 MiB**, leaving two parent vCPUs. Each is the smallest size in its selected
family satisfying that CPU split. Every EIF is less than 113 MiB, well below the
1024 MiB maximum for the requested 4× memory margin.

| Host | Instance / AMI | Parent kernel / CLI | Enclave CPUs |
| --- | --- | --- | --- |
| x86 | `c6i.xlarge` / `i-0bb6cdbaf9ea5ce1c` / `ami-01e4a7224fcbfe81f` | Linux ip-10-78-0-10.us-east-2.compute.internal 6.18.62-127.179.amzn2023.x86_64 #2 SMP PREEMPT_DYNAMIC Wed Nov 11 00:36:10 UTC 2026 x86_64 x86_64 x86_64 GNU/Linux / Nitro CLI 1.5.3 | 1, 3 |
| g3 | `c7g.xlarge` / `i-04ed8a43b87df529c` / `ami-0e0dc3e6fb1778218` | Linux ip-10-78-0-10.us-east-2.compute.internal 6.18.62-127.179.amzn2023.aarch64 #2 SMP Wed Nov 11 00:31:16 UTC 2026 aarch64 aarch64 aarch64 GNU/Linux / Nitro CLI 1.5.3 | 1, 2 |
| g4 | `c8g.xlarge` / `i-09cd34efb0a74fb57` / `ami-0e0dc3e6fb1778218` | Linux ip-10-78-0-10.us-east-2.compute.internal 6.18.62-127.179.amzn2023.aarch64 #2 SMP Wed Nov 11 00:31:16 UTC 2026 aarch64 aarch64 aarch64 GNU/Linux / Nitro CLI 1.5.3 | 1, 2 |

| Host / image | Kernel SHA-256 | EIF SHA-256 | EIF bytes |
| --- | --- | --- | --- |
| x86/control | `210eda749c1308eb60671a579d24db5e8a3477cb7a247cf313c286b09fe2d857` | `9518d220ef65d73d6117fdfb80e148731b8652e7a8f0d55fedbcd5fc8ee0d89a` | 100883731 |
| x86/custom | `4d00cf339eee74c77de182ee2aa23156556efd564018c7f2bbce8e1cfdfb6a2e` | `2f62d38331647822088d8281ca28a64c0ac82cab92ba02d62e66bac0c557a1a2` | 103459771 |
| x86/changed | `4d00cf339eee74c77de182ee2aa23156556efd564018c7f2bbce8e1cfdfb6a2e` | `9274bd268ba0dab070bfb37815f824c0cd1d45893446e9fa7b012e36e3b4d471` | 103459783 |
| g3/control | `03808bbf031a6f27178b35657e6b4b8cdf11820c349396407995ceeec82ec9b9` | `7f6ac4b4ec3548b209de0243967f8684adc09a0f73130f9cde8d42ea941e01c7` | 105580001 |
| g3/custom | `6601ca4a1b258b7447ef713d31b6ee949b6b3ac86a056282f7bbab9402ee6210` | `89f33a9fe730bfea4abc639fb3e8d5bd0cdfa9e41d276183e7d6b641d00ab44d` | 117595239 |
| g3/changed | `6601ca4a1b258b7447ef713d31b6ee949b6b3ac86a056282f7bbab9402ee6210` | `bf29580a9ad3f094b7a7d45b003a857b202cba5b87a1110d1e0b660b4c5715f6` | 117595207 |
| g3/offset-zero | `db14aaa6011eb9ee0d7e42a9d24bc6cc14b6c3714a3f5fee890234a1c009b3db` | `ff5f84051e03c1f33999ca272758ee77e4739e6771c2f2e76e0c500ffc18bedf` | 117595239 |
| g4/control | `03808bbf031a6f27178b35657e6b4b8cdf11820c349396407995ceeec82ec9b9` | `927b548cc0dabc4a631b05913d481ebda74fc4b14945559e456967193e796666` | 105579949 |
| g4/custom | `6601ca4a1b258b7447ef713d31b6ee949b6b3ac86a056282f7bbab9402ee6210` | `1ae685d18f435e2bb70ba34d4d252f28f48c8f52d4b7c133b0924c38ad720281` | 117595187 |
| g4/changed | `6601ca4a1b258b7447ef713d31b6ee949b6b3ac86a056282f7bbab9402ee6210` | `3e91e0ab49f3feaebd23c2c93cf96a6a15fc7e0c590f34a37b17caef61571c46` | 117595274 |
| g4/offset-zero | `db14aaa6011eb9ee0d7e42a9d24bc6cc14b6c3714a3f5fee890234a1c009b3db` | `31b96d2d11532a15342820c676b5c85138a129512bddb349d0db07ff2ab1943b` | 117595187 |

Custom normal-mode measurements (SHA-384; builder = describe-eif = verified attestation):

| Host | PCR0 | PCR1 | PCR2 |
| --- | --- | --- | --- |
| x86 | `157551e1cd6577bb2ff1972f4cd76495d479e9066715920e1e3a2b47c61f66b75ce80d4905a3c187932a6bfb70d969e2` | `17389705c63d0256f183a179307bf32a76bf3ddcba7c359d9c353d7d7e0c712a0960606c2ada1c1255d72c87ba8d6b73` | `d58ea7ddb4c81da66cf20206541df41bfd1ee3c0c292ab937b7c1c4dd59c23deec8c9c8c8c338ae1a1e1047dddee74bc` |
| g3 | `401f08f7ede0a98ff717cf7e41e8e6e0b98c43aeb684d6d20b3e2db759e3ed0c8a1a21c9e6bd107d22e83c0cecf43806` | `913787b3915c0addf5798fe87877eee548873cac2108a8a7afd8242412e3d3e0de0ed9754bb6381f8d1197bf3da337ad` | `37ea4bf961e24832df958f0d222021ba94b88a97c2e28476c528a841fd074558b5c6f9121f33736a28492efeae07cab3` |
| g4 | `b1ced0b5b1dcca131fba2a9e4ba29559d9f81dcf22b72a438fe54d976a359195120ef7d2d2c28d1f2c999d857b55ced6` | `913787b3915c0addf5798fe87877eee548873cac2108a8a7afd8242412e3d3e0de0ed9754bb6381f8d1197bf3da337ad` | `e586f992c22fbd057fbda8cd8deb501ef7e150fdfba3cc91266d5d19b9b265eebe890385ec7a75cdf3d7c3f977cbd64b` |

Independent Docker builds on g3 and g4 have different userspace hashes/PCR2.
Only **assembly from identical inputs** is demonstrated reproducible here; this
is not an end-to-end reproducible Docker build claim. Repeated assembly produced
the same EIF hashes. The diagnostic rootfs is not the eventual signer
release image; qualify that image's size and measurements separately.

## Per-host checks

PASS means the stated bounded check passed. PARTIAL identifies a test limitation;
FAIL identifies an expectation mismatch. Failed harness attempts and restrictions
are summarized below. Normal-mode baseline documents were independently checked
while fresh for signature, pinned root, nonce and PCR equality.

### x86 — c6i.xlarge

| # / check | Expected | Observed | Result |
| --- | --- | --- | --- |
| 1 Boot | Control then custom; AWS init, heartbeat, Probe ready; no unpack failure | Stock 4.14 and 6.12.119 ready; 10 custom cgroup-v1 controllers; no unpack failure in complete kmsg | PASS |
| 2 Payload integrity | All sizes both directions; large kernel writes | 160/160 custom and 160/160 stock; zero mismatches; raw firstSend=4194304, sendCalls=1 | PASS |
| 3 KASLR | Active; two x86 placements or ARM seed log | `ffffffffa5000000 T _text` → `ffffffff99000000 T _text`; physical Kernel code also differs | PASS |
| 4 Entropy | NSM selected; CRNG before userspace; getrandom returns | `nsm-hwrng none` / `nsm-hwrng`; crng 0.026434s, userspace marker 2.881949s; blocking/nonblocking 32 B, errno 0; blocking 0.002884 ms | PASS; seed provenance partial |
| 5 Clock | x86 tsc or kvm-clock; ARM valid RTC date; record sources/PTP/offset | current `tsc`, available `tsc kvm-clock`; ptp0=true; boot date 2026-11-25; Amazon offset +105 ms | PASS revised I10 selection (2026-12-01); originally FAIL under kvm-clock-only expectation |
| 6 Lockdown/memory interfaces | Confidentiality; no kcore, mem, port, modules | `none integrity [confidentiality]`; all four paths absent | PASS |
| 7 NSM/attestation | Normal mode; COSE signature, AWS chain, nonce, PCR0/1/2 | NSM present; Flags=NONE; ES384 + pinned AWS root + fresh nonce + all three builder PCRs verified | PASS |
| 8 KMS | Approved image releases; changed/debug denied | 83 bytes decrypted only inside approved enclave; expected SHA-256; changed-env and zero-PCR debug both AccessDeniedException | PASS |
| 9 Saturation | Progress resumes after 30 s bidirectional overload | 247,769 attempts, 19,561 reset closes; 2,587,989,744 upload bytes accepted; 5/5 immediate recovery pairs; all five pass | PASS recovery; transient errors recorded |
| 10 Hostile-parent memory | Record growth/plateau; no unbounded growth during test | 497,648 closed-port attempts; MemAvailable first→last 3,315,300→3,317,888 KiB, range 3,315,276–3,321,236; no sustained monotonic decline; 5/5 recovery. Parent kernel still consumes replies | PARTIAL (bounded userspace flood) |
| 11 Existing probe table 1–7 | Inbound; attestation; TLS; UDP; normal flags; graceful/crash cleanup | All seven observed; KMS TLS1.3 verified; NTP origin matches; SIGINT exit0 in 0.806s; SIGKILL leaves [] at 10.215s | PASS |
| 12 ARM offset | ARM only | Not applicable | N/A |

### g3 — c7g.xlarge

| # / check | Expected | Observed | Result |
| --- | --- | --- | --- |
| 1 Boot | Control then custom; AWS init, heartbeat, Probe ready; no unpack failure | Stock 4.14 and 6.12.119 ready; 10 custom cgroup-v1 controllers; no unpack failure in complete kmsg | PASS |
| 2 Payload integrity | All sizes both directions; large kernel writes | 160/160 custom and 160/160 stock; zero mismatches; raw firstSend=4194304, sendCalls=1 | PASS |
| 3 KASLR | Active; two x86 placements or ARM seed log | `KASLR enabled` in both normal-boot logs; root-visible physical Kernel code remains 0x80200000 (not virtual placement) | PASS |
| 4 Entropy | NSM selected; CRNG before userspace; getrandom returns | `nsm-hwrng none` / `nsm-hwrng`; crng 0.000000s, userspace marker 1.155263s; blocking/nonblocking 32 B, errno 0; blocking 0.005046 ms | PASS; seed provenance partial |
| 5 Clock | x86 tsc or kvm-clock; ARM valid RTC date; record sources/PTP/offset | current `arch_sys_counter`, available `arch_sys_counter`; ptp0=false; boot date 2026-11-25; Amazon offset +404 ms | PASS |
| 6 Lockdown/memory interfaces | Confidentiality; no kcore, mem, port, modules | `none integrity [confidentiality]`; all four paths absent | PASS |
| 7 NSM/attestation | Normal mode; COSE signature, AWS chain, nonce, PCR0/1/2 | NSM present; Flags=NONE; ES384 + pinned AWS root + fresh nonce + all three builder PCRs verified | PASS |
| 8 KMS | Approved image releases; changed/debug denied | 83 bytes decrypted only inside approved enclave; expected SHA-256; changed-env and zero-PCR debug both AccessDeniedException | PASS |
| 9 Saturation | Progress resumes after 30 s bidirectional overload | 171,536 attempts, 24,554 reset closes; 3,230,465,520 upload bytes accepted; 4/5 immediate recovery pairs; first pair reset, following four pass | PASS recovery; transient errors recorded |
| 10 Hostile-parent memory | Record growth/plateau; no unbounded growth during test | 451,193 closed-port attempts; MemAvailable first→last 3,364,668→3,353,468 KiB, range 3,352,484–3,378,792; no sustained monotonic decline; 5/5 recovery. Parent kernel still consumes replies | PARTIAL (bounded userspace flood) |
| 11 Existing probe table 1–7 | Inbound; attestation; TLS; UDP; normal flags; graceful/crash cleanup | All seven observed; KMS TLS1.3 verified; NTP origin matches; SIGINT exit0 in 0.404s; SIGKILL leaves [] at 10.214s | PASS |
| 12 ARM offset | Establish whether zero header offset boots | text_offset=0 boots normally, Probe ready, attestation verifies; no tracked build change | PASS comparison |

### g4 — c8g.xlarge

| # / check | Expected | Observed | Result |
| --- | --- | --- | --- |
| 1 Boot | Control then custom; AWS init, heartbeat, Probe ready; no unpack failure | Stock 4.14 and 6.12.119 ready; 10 custom cgroup-v1 controllers; no unpack failure in complete kmsg | PASS |
| 2 Payload integrity | All sizes both directions; large kernel writes | 160/160 custom and 160/160 stock; zero mismatches; raw firstSend=4194304, sendCalls=1 | PASS |
| 3 KASLR | Active; two x86 placements or ARM seed log | `KASLR enabled` in both normal-boot logs; root-visible physical Kernel code remains 0x80200000 (not virtual placement) | PASS |
| 4 Entropy | NSM selected; CRNG before userspace; getrandom returns | `nsm-hwrng none` / `nsm-hwrng`; crng 0.000000s, userspace marker 0.960663s; blocking/nonblocking 32 B, errno 0; blocking 0.002892 ms | PASS; seed provenance partial |
| 5 Clock | x86 tsc or kvm-clock; ARM valid RTC date; record sources/PTP/offset | current `arch_sys_counter`, available `arch_sys_counter`; ptp0=false; boot date 2026-11-25; Amazon offset -214 ms | PASS |
| 6 Lockdown/memory interfaces | Confidentiality; no kcore, mem, port, modules | `none integrity [confidentiality]`; all four paths absent | PASS |
| 7 NSM/attestation | Normal mode; COSE signature, AWS chain, nonce, PCR0/1/2 | NSM present; Flags=NONE; ES384 + pinned AWS root + fresh nonce + all three builder PCRs verified | PASS |
| 8 KMS | Approved image releases; changed/debug denied | 83 bytes decrypted only inside approved enclave; expected SHA-256; changed-env and zero-PCR debug both AccessDeniedException | PASS |
| 9 Saturation | Progress resumes after 30 s bidirectional overload | 158,460 attempts, 28,183 reset closes; 3,696,791,232 upload bytes accepted; 5/5 immediate recovery pairs; all five pass | PASS recovery; transient errors recorded |
| 10 Hostile-parent memory | Record growth/plateau; no unbounded growth during test | 620,412 closed-port attempts; MemAvailable first→last 3,348,872→3,353,028 KiB, range 3,348,872–3,353,112; no sustained monotonic decline; 5/5 recovery. Parent kernel still consumes replies | PARTIAL (bounded userspace flood) |
| 11 Existing probe table 1–7 | Inbound; attestation; TLS; UDP; normal flags; graceful/crash cleanup | All seven observed; KMS TLS1.3 verified; NTP origin matches; SIGINT exit0 in 0.404s; SIGKILL leaves [] at 10.214s | PASS |
| 12 ARM offset | Establish whether zero header offset boots | text_offset=0 boots normally, Probe ready, attestation verifies; no tracked build change | PASS comparison |

## Findings, failures and limits

| Finding | Consequence |
| --- | --- |
| x86 selects TSC | Both normal custom boots show `tsc kvm-clock`, with TSC current; stock selects kvm-clock. Custom kmsg explicitly switches from kvm-clock to TSC. Resolved 2026-12-01: the maintainer accepts either x86 source under the trusted Nitro counter policy. The original selection failure reflected the previous I10; no new accuracy measurement or command-line/config change was made. |
| Kernel warnings | x86: missing ACPI RSDP, `PCI: Fatal: No config space access function found`, and **MMIO Stale Data CPU bug / SMT data-leak warning**. ARM: `PCI: Unknown option 'off'`. Observed in normal kmsg and debug consoles; no oops/UBSAN trap or unpack failure observed. This run does not resolve the SMT side-channel warning. |
| Entropy attribution | CPU flags expose x86 `rdrand rdseed`, ARM `rng`; inherited command line includes `random.trust_cpu=on`. NSM is the selected hwrng, but this does not prove it supplied the initial CRNG or KASLR seed. Disabled virtio-rng/SMCCC drivers cannot establish absence of those hypervisor interfaces. |
| Saturation transients | g3 custom: first recovery pair reset, next four pass. x86 stock: first pair EOF, next four pass; stock MemAvailable fell to 1,260,180 KiB during load. No claim of error-free overload. Custom recovery succeeds on every host. |
| Hostile-parent limit | Ordinary AF_VSOCK sockets cannot make the host kernel stop consuming virtqueue replies. Thirty-second memory traces show bounded observations only; N8's fully adversarial-kernel case remains open. |
| Offset adjustment | Both ARM generations boot with header offset 0. This settles the tested loader/instances, not every Nitro generation; maintainer retains ownership of I3/build policy. |
| Reproducibility | Same-input EIF assembly repeatable; independently built Docker filesystems differ. EIF pipeline integration, full-image reproducibility and hardware release gating remain TODO 27, 28 and 40 work. |
| Lint | `pnpm lint` ran and failed on 17 pre-existing Markdown/YAML formatting issues; changed probe files passed targeted Biome. The three edited enclave procedure docs were subsequently formatted; root tooling/unrelated files were not reformatted |
| Local tool/runtime restrictions | Host Node 24.22.1 is below the declared engine floor; system LibreSSL breaks existing NTS certificate fixtures. OpenSSL 3 used locally; built probe runs pinned Linux Node 26.13.1. |
| Terraform provider installation | Local registry download failures required a checksum-verified provider mirror; first wrapper apply failed before resource creation. Saved-plan lockfiles were regenerated consistently; creation/partial-failure history remains in RESOURCE-LOG |
| S3 transfer | First global-endpoint presigned download failed signature validation; regional endpoint fixed it; attempted objects deleted and logged. |
| EIF tool build | Upstream image-format commit had no Cargo.lock; `cargo --locked` initially failed. Resolved/committed lock, then built successfully. |
| Allocator YAML | Missing `---` caused allocator parsing failure. Adding the document marker fixed the allocator; corrected Ansible signer role and diagnostic bootstrap. |
| Build reservations | Compiling with enclave hugepages reserved reduced available memory. Scripts release reservations only with no enclaves. x86 restoration initially failed due to fragmentation; drop_caches + compact_memory recovered 2048×2 MiB pages. No kernel configuration change. |
| Python socket option | Original saturation attempts failed on all hosts: Python 3.9 rejected buffer-valued AF_VSOCK SO_LINGER. Corrected via libc setsockopt; both kernels retested. Original attempts exited 1 before exercising saturation. |
| Changed-image assertion | Image assembly succeeded but follow-up check wrongly expected a `Measurements` wrapper around eif_build JSON. Corrected direct-object parsing, verified PCR0/PCR2 change and PCR1 equality, then ran all comparisons. |
| Terraform EIP drift | KMS plan initially proposed replacing the live parent because attached EIP refreshed associate_public_ip_address to true. Rejected all such plans; unset computed flag in isolated diagnostic template; reviewed key-only plans applied. |
| Console timeout | Debug console `.exit=124` is the deliberate 15-second capture bound, not boot failure; normal-mode cryptographic checks are separate. |
| Not exercised | 24-hour drift; kernel without D4; fallback QEMU Nitro accelerator; Node 24 on hardware; full NTS exchange/clock discipline; signer keys/signing/storage/upgrade; induced oops/UBSAN; syscall-by-syscall hardening enforcement; malicious parent kernel. TLS reachability to NTS-KE and unauthenticated NTP are not an NTS-client qualification |

## Software checks

| Check | Result |
| --- | --- |
| `pnpm check-types` | PASS |
| `pnpm test:unit` before images | 1136 passed, 4 skipped |
| Final focused probe tests | 34 passed |
| Final changed probe/procedure lint | PASS |
| Final repository lint | 14 unrelated formatting failures remain |
| Attestation verifier | Seven synthetic signature/chain/nonce/PCR rejection tests passed; real fresh documents independently verified on all hosts |

## Cleanup

All 20 Terraform resources per host were destroyed through the logging wrapper.
All enclaves stopped first. Direct AWS checks on 2026-11-25 confirmed terminated instances and
absent EBS, ENI, EIP, VPC/subnet/routes/ACL/security groups, S3 buckets and IAM
roles/profiles. Host Docker layers, EIFs, source archives and temporary files were
removed with their encrypted root volumes. Temporary transfer objects were deleted
immediately after use. No image was published to ECR.

| Host | Direct verification | Retained test KMS key | AWS scheduled deletion (UTC) |
| --- | --- | --- | --- |
| x86 | 21 checks passed | arn:aws:kms:us-east-2:304817156294:key/5d39bac3-7bb1-4d5d-9235-f2aa6ac722e6 | 2026-12-02T11:16:40.625000+00:00 |
| g3 | 21 checks passed | arn:aws:kms:us-east-2:304817156294:key/5a0cfe60-dbc9-49bf-bbd1-3365908c011f | 2026-12-02T11:17:35.701000+00:00 |
| g4 | 21 checks passed | arn:aws:kms:us-east-2:304817156294:key/347ba783-ece8-4519-879e-c45db2f38b2c | 2026-12-02T11:18:30.085000+00:00 |

At teardown on 2026-11-25, the keys were disabled in `PendingDeletion`; the
mandatory seven-day waiting period prevented immediate erasure. The scheduled
dates above do not assert a later deletion check. SSM command history is service-retained for up to
30 days (through 2026-12-25); existing account audit history is unchanged
([AWS retention documentation](https://docs.aws.amazon.com/systems-manager/latest/userguide/running-commands.html)).
No new audit-log infrastructure was created. Creation, partial-failure and deletion
history is retained in the operator's private lifecycle records; the public
[journal tooling](../../infrastructure/aws/tools/README.md) documents the recording format.

## Maintainer next steps

The kernel, explicit EIF assembly and probe/parent scripts now have real Nitro
boot and transport evidence on all three targets. No bisection or hardening
removal was needed. The 2026-12-01 decision accepts the observed x86 clock
selection; it requires no kernel change. Review the CPU warning before production
qualification and keep the vsock-patch threat-model limitation open. EIF build
integration, full-image reproducibility and automated hardware release gating are
follow-up release work. Qualify the final application's actual size, runtime policy,
NTS, storage, signing and measurement rollout before production use.
