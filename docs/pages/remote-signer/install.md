# Install

## From source

Requirements: Node.js 26.13.1 or newer in the 26 line (recommended), or 24.22.3
or newer in the 24 line; pnpm 11. Building the native Nitro addon also requires
Zig 0.16.0 on Linux.

```bash
git clone https://github.com/ChainSafe/high-availability-validator
cd high-availability-validator
pnpm install
pnpm build
```

Run it:

```bash
node packages/remote-signer/bin/remote-signer.js --help
```

The rest of these pages write `remote-signer` for that command.

## Docker

```bash
docker build -t chainsafe/remote-signer .
docker run --rm chainsafe/remote-signer --help
```

No image is published yet.

The Dockerfile defaults to a pinned Node 26 image. Use `--build-arg NODE_IMAGE=...`
to select the supported Node 24 fallback; pin its digest for a release.

In a container the signer must listen on `0.0.0.0` to be reachable, which it only does with TLS and bearer tokens configured, or with `--dangerously-insecure`. See [Securing the API](./security.md).

```bash
docker run --rm \
  -v "$PWD/keystores:/keystores:ro" \
  -v "$PWD/password.txt:/password.txt:ro" \
  -v signer-data:/data \
  -p 127.0.0.1:9000:9000 \
  chainsafe/remote-signer start \
    --network hoodi \
    --importKeystores /keystores \
    --importKeystoresPassword /password.txt \
    --dataDir /data \
    --host 0.0.0.0 \
    --dangerously-insecure
```

Keep `/data` on a volume. It holds slashing protection; see [Slashing protection](./slashing-protection.md).
