# Enclave image assembly

This directory assembles an application EIF from a kernel, AWS static init and
an exported application filesystem. The tools run on the build machine. Only the
selected kernel, init and application filesystem are packed into the EIF.

| File                   | Role                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------- |
| `Dockerfile`           | Builds pinned `eif_build` and AWS static init for x86_64 and aarch64; supplies archive tools |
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
- Archive order, ownership, timestamps and gzip metadata are normalized. The
  hostname defaults to `enclave`; `--hostname` can reproduce a recorded input.

AWS init is pinned to `f718dea60a9d9bb8b8682fd852ad793912f3c5db`; image-format to
`5bf1c75115160429a9e1a7575336f77e5808c79a`. Rust 1.94.1 uses the committed lockfile
with `--locked`. The image also records compiler/package versions and init hashes.
