# Enclave kernel

The Linux kernel of the Nitro enclave image. Decision and sources: [05a, Kernel](../../specs/remote-signer/05a-tee-aws.md#kernel).

The kernel is measured into PCR0 and PCR1, so its build is reproducible: every input is pinned by hash.

**Status: written, never built.** The first build attempt on 2026-11-22 failed on network downloads before any step ran. Unverified until it has: the vsock patch applies to 6.12, the configuration resolves with every line of `required.config`, the Debian snapshot has the listed packages, two builds give the same hashes, the boot check passes.

## Inputs

| Input | Pin (`Dockerfile`) |
| --- | --- |
| Build image `debian:trixie-slim` | Image digest |
| Compiler and tools | One dated `snapshot.debian.org` archive |
| Linux 6.12 longterm source | Tarball SHA-256, from kernel.org's signed `sha256sums.asc` |
| AWS's enclave kernel configuration, per architecture | Commit of `aws/aws-nitro-enclaves-sdk-bootstrap` + SHA-256 |
| AWS's vsock patch | Same |
| AWS's kernel command line, per architecture | Same |
| Our configuration changes | `nitro.config` |
| Build timestamp, user, host | Fixed |

## What differs from AWS's kernel

| | AWS (`nitro-cli` blobs / bootstrap repository) | Here |
| --- | --- | --- |
| Version | 4.14.256 / 6.6.79 | 6.12 longterm |
| NSM driver | Patch, built as `nsm.ko`, loaded by `init` | Mainline, built in (`CONFIG_NSM=y`) |
| Loadable modules | Enabled | Disabled |
| vsock pushback patch | Applied | Applied, unchanged |
| aarch64 `text_offset` fix | Applied | Applied |

`required.config` lists the options the build refuses to lose.

## Build

From the repository root, one architecture per run:

```bash
docker build --platform linux/amd64 --output type=local,dest=enclave/kernel/out/x86_64 enclave/kernel
docker build --platform linux/arm64 --output type=local,dest=enclave/kernel/out/aarch64 enclave/kernel
```

| Output | Content |
| --- | --- |
| `bzImage` (x86_64) / `Image` (aarch64) | Kernel |
| `<image>.config` | Final configuration |
| `cmdline` | Kernel command line for `eif_build` |
| `sha256sums` | Hashes of the three files |

## Boot check

```bash
docker build --platform linux/amd64 --target boot-test enclave/kernel
docker build --platform linux/arm64 --target boot-test enclave/kernel
```

Boots the kernel under QEMU with `test/init.c` as its ramdisk. The build fails unless the kernel reports: NSM driver registered, `AF_VSOCK` available, modules disabled.

QEMU is not the Nitro hypervisor. This does not show that the kernel boots in an enclave (05a O10).

## Updating

| Change | Edit |
| --- | --- |
| Kernel point release | `LINUX_VERSION`, `LINUX_SHA256`, `SOURCE_DATE_EPOCH` |
| Compiler | `DEBIAN_IMAGE`, `DEBIAN_SNAPSHOT` |
| Configuration | `nitro.config`, and `required.config` if the option must never be lost |

Any of these changes PCR0 and PCR1.
