FROM rust:1.94.1-bookworm@sha256:6ae102bdbf528294bc79ad6e1fae682f6f7c2a6e6621506ba959f9685b308a55 AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates git pkg-config libssl-dev gcc-aarch64-linux-gnu \
    gcc-x86-64-linux-gnu libc6-dev-arm64-cross libc6-dev-amd64-cross cpio python3 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git clone https://github.com/aws/aws-nitro-enclaves-image-format.git image-format && \
    git -C image-format checkout --detach 5bf1c75115160429a9e1a7575336f77e5808c79a
COPY eif-build.Cargo.lock /src/image-format/Cargo.lock
RUN cd image-format && cargo build --release --locked -j 2 -p eif_build && \
    cp target/release/eif_build /usr/local/bin/eif_build
RUN git clone https://github.com/aws/aws-nitro-enclaves-sdk-bootstrap.git bootstrap && \
    git -C bootstrap checkout --detach f718dea60a9d9bb8b8682fd852ad793912f3c5db && \
    mkdir -p /tools/x86_64 /tools/aarch64 && \
    x86_64-linux-gnu-gcc -static -O2 -Wall -Wextra -o /tools/x86_64/init bootstrap/init/init.c && \
    aarch64-linux-gnu-gcc -static -O2 -Wall -Wextra -o /tools/aarch64/init bootstrap/init/init.c && \
    x86_64-linux-gnu-strip /tools/x86_64/init && aarch64-linux-gnu-strip /tools/aarch64/init && \
    sha256sum bootstrap/init/init.c /tools/*/init > /tools/init-sha256sums && \
    rustc --version > /tools/compiler.txt && \
    x86_64-linux-gnu-gcc --version >> /tools/compiler.txt && \
    aarch64-linux-gnu-gcc --version >> /tools/compiler.txt && \
    dpkg-query -W > /tools/packages.txt
RUN ln -s x86_64 /tools/amd64 && ln -s aarch64 /tools/arm64
WORKDIR /work
