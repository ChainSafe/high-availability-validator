# Override to build from an image already on the machine, e.g. --build-arg NODE_IMAGE=node:24
ARG NODE_IMAGE=node:24-slim

FROM ${NODE_IMAGE} AS build_src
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

COPY . .

# TypeScript packages only: the native addon (bindings/) needs Zig and is not used without a TEE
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
