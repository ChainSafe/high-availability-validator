# Tools that assemble an enclave image, and AWS's init. Usage and update procedure: README.md.
#
# What these stages produce ends up in attested measurements:
#   init       PCR0 and PCR1 (the init binary is in the first ramdisk)
#   cpio, zlib PCR0, PCR1 and PCR2 (they write the bytes of both ramdisks)
# So every input is pinned: images by digest, packages by one dated Debian snapshot, sources by hash.
# The pins are the kernel build's (../kernel/Dockerfile); enclave/test/test_assembly.py checks they agree.

# debian:trixie-slim
ARG DEBIAN_IMAGE=debian@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
ARG RUST_IMAGE=rust:1.94.1-bookworm@sha256:6ae102bdbf528294bc79ad6e1fae682f6f7c2a6e6621506ba959f9685b308a55

# AWS's init, static, for both architectures. Compiled with the kernel's compiler.
FROM --platform=$BUILDPLATFORM ${DEBIAN_IMAGE} AS init
ARG DEBIAN_SNAPSHOT=20261124T000000Z
RUN rm -f /etc/apt/sources.list.d/* && \
  printf '%s\n' \
    "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT} trixie main" \
    "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT} trixie-updates main" \
    "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/${DEBIAN_SNAPSHOT} trixie-security main" \
    > /etc/apt/sources.list && \
  apt-get update && \
  apt-get install -y --no-install-recommends \
    gcc libc6-dev gcc-x86-64-linux-gnu gcc-aarch64-linux-gnu \
    libc6-dev-amd64-cross libc6-dev-arm64-cross && \
  rm -rf /var/lib/apt/lists/*
# aws/aws-nitro-enclaves-sdk-bootstrap
ARG AWS_BOOTSTRAP_COMMIT=f718dea60a9d9bb8b8682fd852ad793912f3c5db
ADD --checksum=sha256:72343e84be7058dd1bfaae4074afd53251f106046eabc94b82651b67d8bab62f \
  https://raw.githubusercontent.com/aws/aws-nitro-enclaves-sdk-bootstrap/${AWS_BOOTSTRAP_COMMIT}/init/init.c /src/init.c
COPY init.sha256 /src/init.sha256
WORKDIR /tools
RUN mkdir x86_64 aarch64 && \
  x86_64-linux-gnu-gcc -static -O2 -o x86_64/init /src/init.c && \
  aarch64-linux-gnu-gcc -static -O2 -o aarch64/init /src/init.c && \
  x86_64-linux-gnu-strip x86_64/init && aarch64-linux-gnu-strip aarch64/init && \
  sha256sum x86_64/init aarch64/init | tee init-sha256sums && \
  { x86_64-linux-gnu-gcc --version; aarch64-linux-gnu-gcc --version; } > init-compiler.txt && \
  dpkg-query -W -f='${Package}=${Version}\n' | LC_ALL=C sort > init-packages.txt
# The binaries must be the reviewed ones: a different hash is a different PCR1.
RUN sha256sum -c /src/init.sha256

FROM ${RUST_IMAGE} AS tools
# The same date as above, for Debian 12: cpio and Python's zlib write the measured ramdisks.
ARG DEBIAN_SNAPSHOT=20261124T000000Z
RUN rm -f /etc/apt/sources.list.d/* && \
  printf '%s\n' \
    "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT} bookworm main" \
    "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT} bookworm-updates main" \
    "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/${DEBIAN_SNAPSHOT} bookworm-security main" \
    > /etc/apt/sources.list && \
  apt-get update && \
  apt-get install -y --no-install-recommends \
    ca-certificates git pkg-config libssl-dev cpio python3 \
    gcc-aarch64-linux-gnu gcc-x86-64-linux-gnu libc6-dev-arm64-cross libc6-dev-amd64-cross && \
  rm -rf /var/lib/apt/lists/*
# aws/aws-nitro-enclaves-image-format. `eif_build` is not measured; its output is.
ARG IMAGE_FORMAT_COMMIT=5bf1c75115160429a9e1a7575336f77e5808c79a
# A commit id names its content; GitHub's generated archives are not guaranteed byte-stable.
RUN git clone https://github.com/aws/aws-nitro-enclaves-image-format.git /src/image-format && \
  git -C /src/image-format checkout --detach ${IMAGE_FORMAT_COMMIT} && \
  test "$(git -C /src/image-format rev-parse HEAD)" = "${IMAGE_FORMAT_COMMIT}"
WORKDIR /src/image-format
# Upstream has no lockfile
COPY eif-build.Cargo.lock Cargo.lock
RUN cargo build --release --locked -j 2 -p eif_build && \
  cp target/release/eif_build /usr/local/bin/eif_build
COPY --from=init /tools /tools
RUN rustc --version > /tools/compiler.txt && cat /tools/init-compiler.txt >> /tools/compiler.txt && \
  dpkg-query -W -f='${Package}=${Version}\n' | LC_ALL=C sort > /tools/packages.txt && \
  ln -s x86_64 /tools/amd64 && ln -s aarch64 /tools/arm64
WORKDIR /work
