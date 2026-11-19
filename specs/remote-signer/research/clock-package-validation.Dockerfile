# Incremental Linux validation against the recorded local dependency image.
# For a clean dependency installation use clock.Dockerfile instead.
ARG VALIDATION_BASE=ha-validator-clock-verified
FROM ${VALIDATION_BASE}
WORKDIR /work
# Keep dependency installation confined to the original container image.
# pnpm 11 otherwise automatically reinstalls when workspace metadata changes.
ENV pnpm_config_verify_deps_before_run=false
RUN rm -rf packages/signer/src packages/signer/test packages/signer/lib
COPY packages/clock ./packages/clock
COPY packages/signer ./packages/signer
COPY pnpm-lock.yaml .gitignore ./
RUN ln -s ../../../clock packages/signer/node_modules/@lodestar/clock \
    && pnpm install --offline --frozen-lockfile --lockfile-only --ignore-scripts \
    && pnpm build
CMD ["sh", "-c", "pnpm test:unit --reporter=dot && pnpm check-types && pnpm lint && pnpm build && pnpm check-build"]
