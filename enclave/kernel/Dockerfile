# Linux kernel for the Nitro enclave image (specs/remote-signer/05a-tee-aws.md, "Kernel").
# Upstream inputs are pinned; local changes are versioned here. Usage: README.md.

# debian:trixie-slim
ARG DEBIAN_IMAGE=debian@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2
ARG NODE26_IMAGE=node:26.13.1-bookworm-slim@sha256:5df79989ed685e09f0a98019db4cebfb22fb9df1a53c0161664a011f7ff6b0f1
ARG NODE24_IMAGE=node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54

# The compiler always runs on the build platform and cross-compiles when the target differs
FROM --platform=$BUILDPLATFORM ${DEBIAN_IMAGE} AS toolchain
# Every package comes from one dated archive snapshot, so a later build installs the same compiler.
# The security archive too: the base image already has packages from it, and their -dev
# packages must match them exactly.
ARG DEBIAN_SNAPSHOT=20261120T000000Z
RUN rm -f /etc/apt/sources.list.d/* && \
  printf '%s\n' \
    "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT} trixie main" \
    "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT} trixie-updates main" \
    "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/${DEBIAN_SNAPSHOT} trixie-security main" \
    > /etc/apt/sources.list && \
  apt-get update && \
  apt-get install -y --no-install-recommends \
    bc bison flex make patch perl xz-utils \
    gcc libc6-dev libelf-dev libssl-dev \
    gcc-x86-64-linux-gnu gcc-aarch64-linux-gnu && \
  rm -rf /var/lib/apt/lists/*

FROM toolchain AS build
ARG LINUX_VERSION=6.12.119
ARG LINUX_SHA256=143b287965acb9e270095b95894e59e2eba306d7e1f6b260d4ba74fca70c0333
ARG LINUX_SIGNATURE_SHA256=b970487aa431c35efb3d3eab3c5cc59f64c033ee9ced59113fc29447ad140665
# aws/aws-nitro-enclaves-sdk-bootstrap: AWS's own enclave kernel build
ARG AWS_BOOTSTRAP=https://raw.githubusercontent.com/aws/aws-nitro-enclaves-sdk-bootstrap/f718dea60a9d9bb8b8682fd852ad793912f3c5db/kernel
# Goes into the kernel's version string. Date of the pinned kernel release.
ARG SOURCE_DATE_EPOCH=1795392000
ARG TARGETARCH

ADD --checksum=sha256:${LINUX_SHA256} \
  https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-${LINUX_VERSION}.tar.xz /src/linux.tar.xz
ADD --checksum=sha256:${LINUX_SIGNATURE_SHA256} \
  https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-${LINUX_VERSION}.tar.sign /src/linux.tar.sign
COPY trusted-keys/gregkh.asc /src/gregkh.asc
ADD --checksum=sha256:8f6a9fa1b02a6ed6ff147f56511f210d06f52bb64c7ad59991ed2c8e64339841 \
  ${AWS_BOOTSTRAP}/microvm-kernel-config-x86_64 /src/aws-config-x86_64
ADD --checksum=sha256:30b77479d7fe4aa594eda1183b6a1194be546ed5a829de2672fa04957f656a8e \
  ${AWS_BOOTSTRAP}/microvm-kernel-config-aarch64 /src/aws-config-aarch64
ADD --checksum=sha256:10e182738c73d88854c480aa22032474cfc9e82443d39ce92bf5fa1684fee68d \
  ${AWS_BOOTSTRAP}/cmdline/x86_64.cmdline /src/aws-cmdline-x86_64
ADD --checksum=sha256:b2863fac918fe57e9083ef434e8ac09a01ab97673f3d14c0afc1c017758ceb44 \
  ${AWS_BOOTSTRAP}/cmdline/aarch64.cmdline /src/aws-cmdline-aarch64
COPY nitro.config required.config /src/
COPY patches/0001-vsock-virtio-remove-reply-pushback.patch /src/vsock-pushback.patch
COPY build.sh /build/build.sh

ENV SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH}
RUN /build/build.sh "${TARGETARCH}"

# Test utilities run on the build platform; QEMU emulates the target CPU.
FROM toolchain AS boot-tools
ARG TARGETARCH
RUN apt-get update && \
  apt-get install -y --no-install-recommends \
    cpio qemu-system-x86 qemu-system-arm libc6-dev-amd64-cross libc6-dev-arm64-cross && \
  rm -rf /var/lib/apt/lists/*
RUN apt-get update && apt-get install -y --no-install-recommends openssl && \
  rm -rf /var/lib/apt/lists/*

# Optional: `--target boot-test` boots the result under QEMU. Not the Nitro hypervisor.
FROM boot-tools AS boot-test
ARG TARGETARCH
COPY --from=build /out/ /out/
COPY test/ /test/
RUN /test/boot.sh "${TARGETARCH}"

# Source files only: never execute target binaries on the build host.
FROM ${NODE26_IMAGE} AS node26
FROM ${NODE24_IMAGE} AS node24

FROM boot-tools AS node-test
ARG TARGETARCH
COPY --from=build /out/ /out/
COPY test/ /test/
RUN --mount=from=node26,target=/node-root sh /test/runtime.sh /node-root /runtimes/node26
RUN --mount=from=node24,target=/node-root sh /test/runtime.sh /node-root /runtimes/node24
RUN /test/boot.sh "${TARGETARCH}" node

# Default target: the kernel image, its configuration, command line and their hashes
FROM scratch AS artifacts
COPY --from=build /out/ /
