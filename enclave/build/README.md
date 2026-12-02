# Enclave image assembly

This directory assembles an application EIF from a kernel, AWS static init and
an exported application filesystem. The tools run on the build machine. Only the
selected kernel, init and application filesystem are packed into the EIF.

| File                   | Role                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------- |
| `Dockerfile`           | Builds pinned `eif_build` and AWS static init for x86_64 and aarch64; supplies archive tools |
| `init.sha256`          | The reviewed init binaries. The image build fails if it produces anything else               |
| `eif-build.Cargo.lock` | Pins the EIF builder's Rust dependencies; upstream did not provide a lockfile                |
| `assemble.py`          | Builds the two ramdisks and EIF; writes input/output hashes and PCR0/1/2                     |

The kernel is built separately in [`../kernel/`](../kernel/README.md). The root
Dockerfile's `enclave` target supplies signer userspace; `parent` exports its
parent runtime. Diagnostic images, raw-vsock helpers, host setup, test execution
and cleanup are in [`../test/`](../test/README.md). This builder does not import
or compile those test helpers.

This assembly method has hardware coverage with the probe. Integrating the full
application into CI and making its filesystem reproducible remain
[TODO 27 and 28](../../TODO.md#image-build-and-release). Moving the tooling does
not establish production readiness for the signer.

## Inputs and build

Use the kernel and unmodified command-line file from one recorded Nitro kernel
CI run, matching the target architecture. Pin the application revision, Node
image digest and metadata. The builder requires an explicit name, version and
fixed build timestamp; it never substitutes the current time.

From the repository root, for x86_64 (`linux/arm64` for Graviton):

```sh
mkdir -p enclave/build/out
docker build -f enclave/build/Dockerfile -t nitro-eif-tools enclave/build
docker build --platform linux/amd64 --target enclave --build-arg NODE_IMAGE=<pinned-image> -t remote-signer-enclave .
docker create --name enclave-export remote-signer-enclave
docker export --output enclave/build/out/rootfs.tar enclave-export
docker image inspect remote-signer-enclave
docker rm enclave-export
```

Save the complete image-inspection
JSON as `enclave/build/out/image-config.json`. Export only trusted build output;
never put credentials or private runtime material in image environment variables.

```sh
docker run --rm --mount type=bind,src=<absolute-repository>,dst=/work nitro-eif-tools python3 enclave/build/assemble.py --arch x86_64 --kernel <bzImage> --cmdline <cmdline-file> --init /tools/x86_64/init --rootfs-tar enclave/build/out/rootfs.tar --image-config enclave/build/out/image-config.json --name remote-signer --version <source-revision> --build-time <fixed-UTC-timestamp> --output enclave/build/out/application
nitro-cli describe-eif --eif-path enclave/build/out/application/enclave.eif
```

For arm64, use `--arch aarch64`, the kernel `Image`, and `/tools/aarch64/init`.
The output directory must not already exist. Outputs include `enclave.eif`, both
ramdisks, `manifest.json` and `measurements.json`. Compare builder PCR0/1/2 with
`describe-eif`; assemble identical inputs twice before asserting repeatability.
Repeatable assembly alone does not make independent application builds reproducible.

## Image contents

- Bootstrap ramdisk: AWS `/init` and `/dev`. The custom modules-disabled kernel
  must have no `nsm.ko`. The optional `--nsm-module` is for stock-kernel controls.
- Application ramdisk: `/rootfs`, `/cmd` and `/env`, following Nitro CLI's
  `ramfs_config.rs` at `536dca352e130e23bb39b6227753c91ad702048d`.
- Command selection: image `CMD`, falling back to `ENTRYPOINT`, matching Nitro CLI.
- Command-line bytes, including trailing newlines, are preserved. Do not pass
  them through shell command substitution.
- Archive order, timestamps and gzip metadata are normalized. The hostname
  defaults to `enclave`; `--hostname` can reproduce a recorded input.
- Ownership: bootstrap files are root's. Application files keep the numeric
  owner and mode the image gives them, so the measured filesystem is the one the
  Dockerfile describes. `assemble.py` therefore runs as root, in the tools container.

## What is measured, and what pins it

A KMS key policy names PCR values. Anyone who rebuilds a release must get the same
values, so everything that reaches a measured byte is pinned. PCR0 covers all of it.

| Measured input | Also in | Produced by | Pinned by |
| --- | --- | --- | --- |
| Kernel, command line | PCR1 | [`../kernel/`](../kernel/README.md) | Kernel build pins; AWS command line by hash |
| AWS `init` binary | PCR1 | `Dockerfile`, stage `init` | Source file by SHA-256 at bootstrap `f718dea6`; compiler image by digest; packages by dated snapshot; **result by `init.sha256`** |
| Bootstrap ramdisk bytes | PCR1 | `assemble.py`: `cpio`, Python `gzip` | Tools image: Rust base image by digest, packages by the same dated snapshot |
| Application ramdisk bytes | PCR2 | Same, from the exported filesystem | Same tools; the filesystem itself is [TODO 28](../../TODO.md#image-build-and-release) |
| EIF name, version, build time | — (metadata, not in PCR0–2) | `assemble.py` arguments | Caller; never the current time |

`eif_build` is not measured. It is pinned anyway (image-format `5bf1c751`, committed
`Cargo.lock`, Rust 1.94.1 by digest) because it computes the PCRs we publish.

The compiler image and snapshot date are **the kernel build's**:
`DEBIAN_IMAGE` and `DEBIAN_SNAPSHOT` have the same value in `../kernel/Dockerfile`
and in this `Dockerfile` (twice: Debian 13 for `init`, Debian 12 for the tools).
`enclave/test/test_assembly.py` fails if they differ, if `init.sha256` is missing a
hash, or if a package install bypasses the snapshot.

## Updating a pin

Every row changes measurements, so every row ends with a new release: new PCRs in
the key policy, and hardware qualification ([TODO 40](../../TODO.md#image-build-and-release)).

| Change | Edit | Then |
| --- | --- | --- |
| Compiler image or package snapshot | `DEBIAN_IMAGE`, `DEBIAN_SNAPSHOT` in `../kernel/Dockerfile` **and** here, to the same values. Use a snapshot date no older than both base images | Build this image: it fails at `sha256sum -c` and prints the new init hashes. Review the package differences (`/tools/init-packages.txt`, `/tools/packages.txt`), then replace `init.sha256` |
| AWS init source | `AWS_BOOTSTRAP_COMMIT` and the `ADD --checksum` of `init.c`. Read the upstream diff first | Same: the build prints the new hashes; replace `init.sha256` |
| Rust image | `RUST_IMAGE`. Its Debian release must have the snapshot date available | Rebuild; assemble one image twice and compare |
| EIF builder | `IMAGE_FORMAT_COMMIT`; regenerate `eif-build.Cargo.lock` with `cargo generate-lockfile` at that commit | Rebuild; compare builder PCRs with `nitro-cli describe-eif` |

To see what a build produced:

```sh
docker run --rm nitro-eif-tools cat /tools/init-sha256sums /tools/compiler.txt
```

The binaries in `init.sha256` (2026-12-02) are built from the same source as the ones
the 2026-11-25 hardware qualification ran, with the kernel's compiler instead of
Debian 12's. They have not run on hardware yet; the next qualification covers them.

`init.sha256` is checked on whichever machine builds the image. A different build
architecture that produced different bytes would fail there rather than change
PCR1 silently. The [Enclave image tools](../../.github/workflows/enclave-build.yml) workflow
builds the image on x86_64 and arm64 whenever a pin changes, and weekly.
