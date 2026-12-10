# Nitro qualification after local validation

Local QEMU results do not establish Nitro support. Use disposable x86_64 and
Graviton parents with enclave support, current parent OS/CLI, allocator capacity,
and test-only keys. Record instance type, AMI, parent kernel, CLI version,
architecture, allocated memory/CPUs, source revision, kernel and EIF hashes.
Never use validator production keys for this procedure.

The [2026-11-25 probe qualification](../../specs/research/nitro-kernel-hardware-results.md)
ran on c6i, Graviton3 and Graviton4. The wider production gates below remain
separate; that run excluded 24-hour drift and an unpatched vsock kernel.

## Prepare the actual image

1. Build kernel artifacts and both local Node tests as in [README](README.md).
2. Assemble the real EIF with that kernel/command line, reviewed AWS `init`, and
   a bootstrap ramdisk **without `nsm.ko`**. Include the chosen Node runtime,
   dynamic loader/shared-library closure, CA roots, signer and Linux native addon.
   Use the [explicit two-ramdisk assembler](../build/README.md) and the
   [hardware test scripts](../test/README.md), tested
   on all three hosts. Production reproducible-image integration remains spec
   TODO 27 work; the kernel test ramdisk does not replace AWS init.
3. Run `nitro-cli describe-eif --eif-path <image.eif>`. Record PCR0/1/2 and compare
   independent builds for each architecture. Do not change the installed CLI's
   shared blob directory to select a kernel; use explicit builder inputs.

## Boot and communication

Run control and custom EIFs in normal mode first. For diagnosis only, launch with `nitro-cli run-enclave
--eif-path <probe.eif> --cpu-count 2 --memory 2048 --debug-mode --attach-console`.
Adjust resources to fit the parent. Debug PCRs are zero and must never be authorized
for release of real keys.

- Confirm guest `uname`, exact Node/glibc versions, native addon load, and startup
  through AWS init's parent heartbeat. Exercise both Node majors on both targets.
- Confirm `/dev/nsm`, successful bounded NSM ioctls, attestation retrieval, and
  availability of cryptographic randomness before any signer/key initialization.
  Check the NSM RNG is selected/credited; QEMU has no NSM and shows nothing about it.
- Exercise inbound and outbound TLS through the actual vsock bridge. Verify peer
  certificates and preserve TLS termination inside the enclave.
- Saturate both directions concurrently beyond virtqueue/socket-buffer capacity;
  include many connections, slow/stopped readers, connection resets and reconnects.
  Bound test duration and verify progress resumes, memory stays bounded, and no
  worker/kernel stalls occur. This qualifies the downstream vsock patch; a normal
  echo or Unix-socket test does not.
- Test low resources, malformed NSM requests/launch input, process failure, parent
  forwarder restart and enclave restart. Capture startup latency and memory usage.

## Kernel facts to record

AWS's loader and hypervisor are tested against AWS's kernels. Two other builders' kernels passed
QEMU and failed here ([research](../../specs/research/nitro-kernel-requirements.md), section 16).
Record each item per architecture, from the debug console and from inside the enclave. Ids are
from [05d](../../specs/remote-signer/05d-nitro-kernel.md).

| Record                                                                                                                                | Expect                                                                     | Decides            |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------ |
| Boot to the heartbeat with AWS `init` and a ramdisk as large as the release's                                                         | No `Initramfs unpacking failed`                                            | I1 to I4, I12, I13 |
| Payloads of 16 KiB, 64 KiB and 1 MiB through vsock in both directions, compared byte for byte                                         | Identical                                                                  | D1, N13            |
| aarch64 console: `KASLR enabled` or `KASLR disabled due to lack of seed`; x86_64: a kernel address on two boots                       | Only if KASLR is kept (O1)                                                 | D5                 |
| `/sys/class/misc/hw_random/rng_available` and `rng_current`; console time of `random: crng init done`                                 | `nsm-hwrng none`, `nsm-hwrng`; before PID 1                                | I9, D14            |
| `/sys/devices/system/clocksource/clocksource0/{current,available}_clocksource`; elapsed-counter progress; `/dev/ptp0`; `date` at boot | x86_64 `tsc` or `kvm-clock`; ARM architectural counter and PL031 boot date | I10                |
| `/sys/kernel/security/lockdown`                                                                                                       | `[confidentiality]`, if D15 is adopted                                     | D15                |
| aarch64 with `text_offset` left at 0 (a second test image)                                                                            | Shows whether the adjustment is still needed                               | I3                 |
| The saturation test above on a kernel built **without** the vsock patch                                                               | Shows whether the deadlock still occurs                                    | D4                 |
| Guest `MemAvailable` while the parent opens connections to closed ports as fast as it can and reads nothing                           | Bounded, or the time to exhaustion                                         | D4                 |

The [2026-12-01 clock decision](../../specs/remote-signer/08-clock.md#nitro-elapsed-time-decision)
accepts Nitro's elapsed counter under the trusted-hypervisor model. Record the
selected source and confirm the counter advances. A 24-hour drift run is optional
characterization; a separate adversarial counter proof is not a Nitro release gate.
The application's authenticated external quorum remains responsible for wall time.

A boot failure is bisected by removing deviations one at a time, in the order D5, D14, D16, D15, D18.

## Attestation and upgrade

Repeat using **normal mode**, omitting both debug flags:

1. Verify the attestation certificate chain, nonce/public-key binding, and measured
   image. Use a dedicated test KMS key restricted to the expected measurements and
   parent role; verify plaintext is returned only inside the intended enclave.
2. Verify a changed image and debug image cannot obtain the test key. An accepted
   signed attestation identifies an image; it does not prove that image is secure.
3. Authorize a second test release, replace/restart signers with their shared
   slashing history intact, verify signing safety, then revoke the old release.
   Confirm a new boot of the old release is denied. Existing enclaves that already
   hold keys must be terminated separately.

Keep all evidence with the release. A kernel/runtime candidate is ready for
production promotion only after these gates and the separate signer clock,
key-release and storage requirements are satisfied.
