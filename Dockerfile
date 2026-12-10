# Override for the supported Node 24 fallback; pin the image digest for releases.
ARG NODE_IMAGE=node:26.13.1-bookworm-slim@sha256:5df79989ed685e09f0a98019db4cebfb22fb9df1a53c0161664a011f7ff6b0f1

FROM ${NODE_IMAGE} AS build_deps
WORKDIR /usr/app
ENV CI=true
RUN npm install -g corepack@0.36.0

# Dependencies first, from the manifests only: a source change does not download anything again
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/clock/package.json packages/clock/
COPY packages/ha-validator/package.json packages/ha-validator/
COPY packages/remote-signer/package.json packages/remote-signer/
COPY packages/signer/package.json packages/signer/
COPY bindings/package.json bindings/
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
  corepack enable && corepack prepare --activate && \
  pnpm install --frozen-lockfile && \
  # pnpm skips an optional package whose download failed; the compiler's platform binary is one.
  # Fail here rather than cache a layer that cannot build.
  pnpm exec tsc --version

# Linux validation with the same runtime used by the signer.
FROM build_deps AS test_deps
RUN apt-get update && apt-get install -y --no-install-recommends openssl procps && \
  rm -rf /var/lib/apt/lists/*
FROM test_deps AS test
COPY . .
RUN pnpm --filter "./packages/*" build && pnpm check-types && chown -R node:node /usr/app
# Permission-denial tests must run without root's ability to bypass file modes.
USER node
RUN node node_modules/vitest/vitest.mjs run --project unit --project unit-minimal --silent && \
  node node_modules/vitest/vitest.mjs run --project e2e --project e2e-mainnet --silent

# TypeScript packages only: the native addon (bindings/) needs Zig and is not used without a TEE
FROM build_deps AS build_src
COPY . .
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
  pnpm install --frozen-lockfile --offline && \
  pnpm --filter "./packages/*" build

# Compile diagnostics only for the test image; keep them outside the package's lib/.
FROM build_src AS build_probe
RUN pnpm --filter @chainsafe/remote-signer build:probe

FROM build_src AS build_prod
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
  pnpm clean:nm && \
  pnpm install --frozen-lockfile --prod --offline

# Only what runs. The image, and with it an enclave's measurement, must not change with a
# document or a test, hold a stray file from the builder's directory, or depend on the
# builder's umask or on when pnpm ran (enclave/build/README.md "Application filesystem").
FROM build_prod AS runtime
RUN mkdir /out && \
  cp -a --parents LICENSE node_modules \
  packages/*/package.json packages/*/LICENSE packages/*/lib packages/*/bin packages/*/node_modules \
  bindings/package.json bindings/LICENSE bindings/src bindings/node_modules /out/ && \
  # pnpm's own bookkeeping, with the time of the install in it
  rm /out/node_modules/.modules.yaml /out/node_modules/.pnpm-workspace-state-v1.json && \
  # Git records only the executable bit; the rest of a checked-out mode is the builder's umask
  find /out -name node_modules -prune -o -exec chmod u=rwX,go=rX {} +

FROM ${NODE_IMAGE} AS remote-signer
WORKDIR /usr/app
COPY --from=runtime /out .

ENTRYPOINT ["node", "./packages/remote-signer/bin/remote-signer.js"]

# Drop-in for the Web3Signer image in kurtosis' ethereum-package: the entrypoint translates the
# Web3Signer command line the package passes into `remote-signer start` flags. Testing only.
FROM remote-signer AS kurtosis
COPY --chmod=0755 kurtosis/entrypoint.sh /usr/local/bin/kurtosis-entrypoint
ENTRYPOINT ["/usr/local/bin/kurtosis-entrypoint"]

# ---- AWS Nitro (05a, enclave/README.md) ----

# Zig for the native addon (vsock, NSM), pinned by the hash in ziglang.org/download/index.json.
# One stage per architecture: only the one for the target platform is built.
# The addon targets glibc 2.28, the Node.js 24/26 floor (nodejs/node BUILDING.md): built
# against this image's own glibc it does not load on Amazon Linux 2023 (glibc 2.34).
FROM ${NODE_IMAGE} AS zig-arm64
ENV ZIG_TARGET=aarch64-linux-gnu.2.28
ADD --checksum=sha256:ea4b09bfb22ec6f6c6ceac57ab63efb6b46e17ab08d21f69f3a48b38e1534f17 \
  https://ziglang.org/download/0.16.0/zig-aarch64-linux-0.16.0.tar.xz /zig.tar.xz

FROM ${NODE_IMAGE} AS zig-amd64
ENV ZIG_TARGET=x86_64-linux-gnu.2.28
ADD --checksum=sha256:70e49664a74374b48b51e6f3fdfbf437f6395d42509050588bd49abe52ba3d00 \
  https://ziglang.org/download/0.16.0/zig-x86_64-linux-0.16.0.tar.xz /zig.tar.xz

FROM zig-${TARGETARCH} AS build_native
RUN apt-get update && \
  apt-get install -y --no-install-recommends xz-utils ca-certificates && \
  rm -rf /var/lib/apt/lists/* && \
  mkdir /opt/zig && tar -xJf /zig.tar.xz -C /opt/zig --strip-components=1
WORKDIR /usr/app
COPY build.zig build.zig.zon LICENSE ./
COPY packages-zig packages-zig
COPY bindings/napi bindings/napi
# Use BuildKit's HTTPS downloader; Zig's TLS client can fail fetching these archives.
# Keep these commits/checksums in sync with build.zig.zon. Zig verifies the package
# content hashes independently; an offline build cannot silently fetch another input.
ADD --checksum=sha256:646916ec05d39b74b10375467e67ae4ae88969d3184c0ddade99d099ffcc54ec \
  https://github.com/chainsafe/zbuild/archive/f7d5f19de09f2808e54acf599605f9e18c9bd804.tar.gz /tmp/zig-deps/zbuild.tar.gz
ADD --checksum=sha256:031bee6535123ea00439d87c1cff28239f6ee45f96d61a4ba27b88e6583217ec \
  https://github.com/ChainSafe/zapi/archive/0cc6b2cd22e5a7be1a204bc4a1d13b0a368b3f69.tar.gz /tmp/zig-deps/zapi.tar.gz
RUN --network=none /opt/zig/zig fetch /tmp/zig-deps/zbuild.tar.gz && \
  /opt/zig/zig fetch /tmp/zig-deps/zapi.tar.gz && \
  /opt/zig/zig build build-lib:bindings -Dtarget="${ZIG_TARGET}" -Doptimize=ReleaseSafe -Dcpu=baseline \
  --prefix bindings/zig-out

# The signer with its native addon: what both sides of the vsock channel run
FROM remote-signer AS nitro
COPY --from=build_native /usr/app/bindings/zig-out bindings/zig-out
# The addon is a dependency of the remote-signer package only: fail the build if it does not load
WORKDIR /usr/app/packages/remote-signer
RUN node --input-type=module -e \
  "const n = await import('@lodestar/native-nitro'); if (!n.vsock.supported) process.exit(1)"

# Enclave image of the signer. `nitro-cli build-enclave` takes the command from CMD alone and
# ignores ENTRYPOINT when a CMD is set (aws-nitro-enclaves-cli, enclave_build/src/docker.rs).
# The command needs its full path: AWS's init looks for it in /sbin, /usr/sbin, /bin and
# /usr/bin only (aws-nitro-enclaves-sdk-bootstrap, init/init.c, DEFAULT_PATH_ENV), whatever
# PATH the image sets, and the Node.js image has node in /usr/local/bin. With a bare `node`
# the enclave prints `execvpe: node: No such file or directory` and reboots.
FROM nitro AS enclave
ENTRYPOINT []
CMD ["/usr/local/bin/node", "/usr/app/packages/remote-signer/bin/remote-signer.js", "enclave", "--tee", "nitro"]

# Enclave image of the hardware probe: diagnostics only, not a signer
FROM nitro AS enclave-probe
COPY --from=build_probe /usr/app/packages/remote-signer/test-build /usr/app/packages/remote-signer/test-build
ENTRYPOINT []
CMD ["/usr/local/bin/node", "/usr/app/packages/remote-signer/test-build/test/probe/run.js", "enclave-probe", "--tee", "nitro"]

# The parent instance's files, for `docker build --target parent --output type=local,dest=<dir>`:
# the forwarder is the same executable, run with the Node.js binary next to it.
# Host glibc, libstdc++ and libatomic must be installed (enclave/README.md).
FROM scratch AS parent
COPY --from=nitro /usr/app /app
COPY --from=nitro /usr/local/bin/node /bin/node
COPY --chmod=0755 packages/remote-signer/bin/nitro-parent.sh /bin/remote-signer

# The default target is the plain signer
FROM remote-signer
