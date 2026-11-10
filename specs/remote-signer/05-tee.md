# 05 — TEE Backend

A TEE backend has two halves. Selected by `--tee <name>`.

## Interfaces

```ts
import type {Duplex} from "node:stream";

/** Duplex byte stream carrying RPC frames (02) */
type Channel = Duplex;

/** Host half. Untrusted. */
interface TeeHost {
  name: string;
  /** Start the core, start the outbound proxy, return a connected channel */
  launch(): Promise<TeeHandle>;
}

interface TeeHandle {
  channel: Channel;
  /** Resolves when the core exits, with exit reason */
  exited: Promise<{code: number | null; reason: string}>;
  terminate(): Promise<void>;
}

/** Core half. Trusted. Injected into SignerCore. */
interface TeePlatform {
  name: string;
  /** Accept the single host RPC connection */
  accept(): Promise<Channel>;
  /** Raw outbound TCP. Core layers TLS on top and verifies the server itself. */
  dial(host: string, port: number): Promise<Duplex>;
  /** Signed attestation document. Throws if unsupported. */
  attest(opts: {publicKey?: Uint8Array; nonce?: Uint8Array; userData?: Uint8Array}): Promise<Uint8Array>;
}
```

Rules:

- `dial` output is untrusted transport. Every consumer wraps it in TLS with CA roots from the core image.
- No other I/O is available to core code. No direct `net`, `fs`, `fetch` in the core outside `TeePlatform`.

## Backends

| | `none` | `mock` | `nitro` |
| --- | --- | --- | --- |
| Core location | Host process | Child process | Nitro enclave |
| Channel | None (direct call) | Unix socket | vsock |
| `dial` | `net.connect` | Via host proxy over unix socket | Via host proxy over vsock |
| `attest` | Throws | Unsigned fake document | NSM device |
| Purpose | Dev, non-TEE prod, embedded | CI coverage of RPC + proxy | Production |

Later: GCP Confidential Space, Azure confidential VMs/containers, SGX/TDX/SEV on bare metal. Each = one `TeeHost` + one `TeePlatform` + one `KeyRelease`.

## Outbound proxy

Host side of `dial`.

- Core opens a proxy connection, sends one line `CONNECT <host> <port>\n`, host replies `OK\n` or `ERR <msg>\n`, then raw bytes both ways.
- Host enforces an allowlist of `host:port` from host config. Defence in depth only; core does not rely on it.
- Host sees TLS ciphertext only.

## Nitro

### Image

- Docker image: Node runtime + bundled core entrypoint + CA roots. No shell, no package manager.
- `nitro-cli build-enclave` → EIF + PCR0/1/2.
- Build must be reproducible: pinned base image digest, pinned Node, lockfile install, deterministic bundle. PCR0 published per release.
- Debug mode enclaves (`--debug-mode`) produce zero PCRs; KMS policy then never matches. Never used in production.

### Launch (`TeeHost.launch`)

1. `nitro-cli run-enclave --eif-path <eif> --cpu-count <n> --memory <mib> --enclave-cid <cid>`.
2. Listen on vsock port `PROXY_PORT` (outbound proxy).
3. Connect vsock `<cid>:RPC_PORT`, retry until accepted or timeout 60 s.
4. Poll `nitro-cli describe-enclaves`; enclave gone → resolve `exited`.
5. `terminate` → `nitro-cli terminate-enclave`.

| Constant | Value |
| --- | --- |
| `RPC_PORT` | 5000 (core listens) |
| `PROXY_PORT` | 5001 (host listens, CID 3) |
| Default memory | 2048 MiB |
| Default CPUs | 2 |

### Platform (`TeePlatform`)

| Method | Implementation |
| --- | --- |
| `accept` | vsock listen on `RPC_PORT`, accept one connection from parent CID 3, reject others |
| `dial` | vsock connect to CID 3 `PROXY_PORT`, `CONNECT` handshake |
| `attest` | `/dev/nsm` ioctl `Attestation{public_key, nonce, user_data}` → COSE_Sign1 document |

Entropy: seed from NSM `GetRandom` at start.

### Native dependency (Q7)

Node lacks `AF_VSOCK` and NSM ioctl. Options:

| Option | Pro | Con |
| --- | --- | --- |
| N-API addon: vsock connect/listen + NSM attest/random | One artifact, no extra processes, small | Native build in image |
| `socat` vsock↔TCP shims + separate NSM helper binary | No addon | More processes, more moving parts in TEE |

### Host requirements

- Nitro-capable instance type, enclave support enabled.
- `nitro-cli` + allocator service installed; hugepage memory reserved ≥ enclave memory.
- Instance role: `kms:Decrypt` on bundle key; read on bundle location.

## Enclave entrypoint

Same for every TEE backend; only the injected `TeePlatform` differs.

```
platform = createPlatform(TEE_NAME)        # fixed at image build
channel  = await platform.accept()
core     = new SignerCore({platform, ...})
serveRpc(channel, core)                    # 02
on channel close or fatal error → process.exit(1)
```
