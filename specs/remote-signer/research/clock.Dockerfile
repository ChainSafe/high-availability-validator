# Research/validation image only; not a signer deployment image.
ARG NODE_IMAGE=node:24.22.1-bookworm
FROM ${NODE_IMAGE} AS tests
ENV NODE_OPTIONS=--dns-result-order=ipv4first
RUN npm install --prefix /opt/clock-node "node-linux-$(node -p process.arch)@24.22.1" \
    && ln -s "/opt/clock-node/node_modules/node-linux-$(node -p process.arch)/bin/node" /opt/clock-node/node \
    && npm install --global pnpm@11.0.0
ENV PATH=/opt/clock-node:$PATH
WORKDIR /work
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/clock/package.json ./packages/clock/package.json
COPY packages/ha-validator/package.json ./packages/ha-validator/package.json
COPY packages/remote-signer/package.json ./packages/remote-signer/package.json
COPY packages/signer/package.json ./packages/signer/package.json
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --config.fetch-timeout=600000 \
    && pnpm exec biome --version
COPY . .
RUN pnpm build
CMD ["pnpm", "test:unit", "--reporter=dot"]

FROM ${NODE_IMAGE} AS nts
COPY specs/remote-signer/research/install-go.mjs /tmp/install-go.mjs
RUN node /tmp/install-go.mjs
ENV PATH=/usr/local/go/bin:$PATH
ENV GOBIN=/opt/nts
RUN go install github.com/facebook/time/ntp/ntske/cmd/ntsketest@62fc415c683e157653af71e4ac34216eedaf5879
WORKDIR /probe
RUN go mod init clock-research && go get github.com/facebook/time@62fc415c683e157653af71e4ac34216eedaf5879
COPY specs/remote-signer/research/nts-probe.go ./main.go
RUN go mod tidy && go build -o /opt/nts/ntsprobe ./main.go

FROM tests AS research
COPY --from=nts /opt/nts/ntsketest /usr/local/bin/ntsketest
COPY --from=nts /opt/nts/ntsprobe /usr/local/bin/ntsprobe
COPY --from=nts /usr/local/go/bin/gofmt /usr/local/bin/gofmt
