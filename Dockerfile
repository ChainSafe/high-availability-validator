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
RUN apt-get update && apt-get install -y --no-install-recommends openssl && \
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
  pnpm --filter "./packages/*" build && \
  pnpm clean:nm && \
  pnpm install --frozen-lockfile --prod --offline

# Copy built src + node_modules to a new layer to prune unnecessary fs
FROM ${NODE_IMAGE} AS remote-signer
WORKDIR /usr/app
COPY --from=build_src /usr/app .

ENTRYPOINT ["node", "./packages/remote-signer/bin/remote-signer.js"]

# Drop-in for the Web3Signer image in kurtosis' ethereum-package: the entrypoint translates the
# Web3Signer command line the package passes into `remote-signer start` flags. Testing only.
FROM remote-signer AS kurtosis
COPY kurtosis/entrypoint.sh /usr/local/bin/kurtosis-entrypoint
RUN chmod +x /usr/local/bin/kurtosis-entrypoint
ENTRYPOINT ["/usr/local/bin/kurtosis-entrypoint"]

# The default target is the plain signer
FROM remote-signer
