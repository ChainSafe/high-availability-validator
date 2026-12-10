# 05 — TEE Platform

The signer runs unchanged on every platform. A platform supplies three things: inbound connections, outbound connections, attestation. Selected by `--tee <name>`.

Only Nitro needs a helper outside the TEE (the forwarder, below).

## Interface

```ts
import type {Duplex} from "node:stream";

interface Listener {
  /** Raw inbound byte streams. The API server layers TLS on top. */
  connections: AsyncIterable<Duplex>;
  /** Port actually bound */
  port: number;
  close(): Promise<void>;
}

interface Evidence {
  /** "nitro-cose" | "mock" | later: "snp-report", "tdx-quote", "gcp-oidc", ... */
  format: string;
  data: Uint8Array;
}

interface AttestOptions {
  /** Key the verifier should encrypt to */
  publicKey?: Uint8Array;
  nonce?: Uint8Array;
}

/** One UDP association with a single remote address */
interface DatagramSocket {
  /** Best effort */
  send(data: Uint8Array): void;
  onMessage: (data: Uint8Array) => void;
  /** At most once: the association failed or the far side ended it */
  onClose: (error?: Error) => void;
  close(): void;
}

interface TeePlatform {
  name: string;
  /** The operator trusts host and disk: local stores, host clock, passphrase allowed. False in every TEE. */
  hostTrusted: boolean;
  listen(port: number, host: string): Promise<Listener>;
  /** Raw outbound TCP. Caller layers TLS on top and verifies the server itself. */
  dial(host: string, port: number): Promise<Duplex>;
  /** Outbound UDP to one address. Caller authenticates every datagram itself (08: NTS). */
  dialDatagram(host: string, port: number): Promise<DatagramSocket>;
  /** Throws if the platform has no attestation */
  attest(opts: AttestOptions): Promise<Evidence>;
}
```

Rules:

- `listen`, `dial` and `dialDatagram` are untrusted transport. A datagram may be dropped, delayed, duplicated or forged.
- `listen` and `dial` streams: Secrets cross them only inside TLS ended in the signer.
- All signer network I/O goes through `TeePlatform`. No direct `net`, `fetch` or cloud SDK transport elsewhere.
- `attest` binding: platforms with named fields (Nitro) set them; platforms with 64 bytes of report data set `sha512(publicKey || nonce)`.
- A `KeyRelease` (04) declares which `Evidence.format` values it accepts.

## Platforms

| | `none` | `mock` (tests only) | `nitro` |
| --- | --- | --- | --- |
| Signer location | Plain process | Child process | Nitro enclave |
| `listen` | `net.createServer` | Unix socket, via forwarder | vsock, via forwarder |
| `dial` | `net.connect` | Unix socket, via forwarder | vsock, via forwarder |
| `attest` | Throws | Unsigned fake document | NSM device |
| Forwarder | No | Yes (same code, unix sockets) | Yes |
| Purpose | Dev, non-TEE prod, embedded | CI coverage of the forwarder path | Production |

Later, all without a forwarder (native network; `listen` / `dial` as `none`):

| Platform | `attest` | Key release |
| --- | --- | --- |
| GCP Confidential Space | Attestation token from the launcher | Workload identity federation → Cloud KMS |
| Azure confidential containers | SNP report → Azure Attestation token | Key Vault Secure Key Release |
| Bare metal SEV-SNP / TDX | Raw report / quote | Self-hosted key broker |

Each = one `TeePlatform` + one `KeyRelease`. Researched in [05b](./05b-tee-gcp.md) (GCP: the release rule cannot be locked against the operator's cloud administrators) and [05c](./05c-tee-azure.md) (Azure: the key is exported into the TEE, not used by an attested decrypt). Bare metal: not verified. Corrections these imply for this document are listed in [TODO](../../TODO.md).

## Forwarder

Untrusted process outside the TEE. `remote-signer start --tee nitro` on the parent instance runs it. No signer logic, no secrets, no parsing of forwarded bytes.

| Function | Direction | Detail |
| --- | --- | --- |
| Launch | — | Start the signer (enclave, or child process for `mock`), watch it, exit when it exits |
| Launch config | Signer → forwarder | Signer connects `CONFIG_PORT`, reads one `LaunchConfig` (06): 4-byte big-endian length, then UTF-8 JSON. On Nitro it carries the instance-role credentials (05a). |
| Inbound | Client → signer | TCP `--host:--port` → vsock `<cid>:<port>`. Same for the metrics port. Port numbers map 1:1. |
| Outbound TCP | Signer → world | Signer connects `PROXY_PORT`, sends `CONNECT <host> <port>\n`, forwarder replies `OK\n` or `ERR <msg>\n`, then raw bytes. Line ≤ 512 bytes; host is `[A-Za-z0-9._:-]{1,253}`. |
| Outbound UDP | Signer ↔ one address | Same port and reply, request `UDP <host> <port>\n`. Then datagrams both ways, each a 2-byte big-endian length and that many bytes. The forwarder resolves the name once and uses a connected UDP socket: only that address is relayed. While 1 MiB waits unsent, datagrams are dropped. |
| Logs | Signer → forwarder | Signer connects `LOG_PORT`, writes log lines; forwarder prints them |
| Liveness | Forwarder → signer | The signer keeps the `LOG_PORT` stream open. When it closes the forwarder is gone: the signer stops and exits 1, which frees the store for the next signer. |
| Stop | Forwarder → signer | The forwarder writes `STOP\n` on the `LOG_PORT` stream. The signer drains, flushes history, releases the store and exits 0. Still running after 30 s: ended from outside (`SIGTERM`, then `SIGKILL` after another 5 s if needed; or `terminate-enclave`). |

| Constant | Value |
| --- | --- |
| `CONFIG_PORT` | 5000 (forwarder listens, CID 3) |
| `PROXY_PORT` | 5001 (forwarder listens, CID 3) |
| `LOG_PORT` | 5002 (forwarder listens, CID 3) |

- Inbound TCP listeners open only after the signer accepts on its API port. Timeout 120 s → terminate, exit 1. The forwarder then logs `Forwarder ready host=… port=…`.
- API and metrics ports must differ: both map 1:1 onto the signer's side of the channel.
- Channel: vsock on Nitro.
- `mock` is not in the executable. Its unix-socket channel, child-process launcher and platform are in `test/utils/mock`; the tests start them through `test/utils/mock/cli.ts`, which is the executable with that platform added. Channel there: unix sockets `<dir>/<forwarder|signer>-<port>.sock`. Its host is trusted (`hostTrusted`): `file` and `memory` stores, the host clock and a passphrase are allowed. TLS and tokens stay mandatory.
- A platform behind a forwarder is one `Tee` (`cli/tee.ts`): `launch` gives the forwarder its channel and launcher, `createPlatform` gives the signer its platform. The executable has `nitro`.
- `STOP` comes from the untrusted side and is harmless: whoever can send it can also end the enclave.
- Outbound: every destination the signer asks for. There is no allowlist: where the signer connects is decided inside the TEE by the measured image and the bundle, and the forwarder is the untrusted side (decided 2026-11-23). Egress is restricted in the network ([firewall-settings](./firewall-settings.md)).
- A UDP destination that refuses or cannot be sent to closes the association.
- Probe image (05a "Hardware probe"): the separate `test/probe` executable in place of the signer's `enclave` command, started with `start --probe`. Diagnostics over plain HTTP on the API port; no bundle, no key, no signing.
- `file://` bundles: the forwarder reads the file and includes the bytes in `LaunchConfig.files`. Bundles are authenticated ciphertext.
- Launch config is untrusted input to the signer (01).

## Nitro

Detail, sources and pending corrections: [05a](./05a-tee-aws.md).

### Image

- Docker image: Node runtime + bundled `remote-signer` + CA roots. No shell, no package manager.
- Entrypoint: `remote-signer enclave` (hidden command): create `nitro` platform → redirect logs to `LOG_PORT` → read launch config → run the `start` handler (06).
- `nitro-cli build-enclave` → EIF + PCR0/1/2.
- Build must be reproducible: pinned base image digest, pinned Node, lockfile install, deterministic bundle. PCR0 published per release.
- Debug mode enclaves (`--debug-mode`) produce zero PCRs; KMS policy then never matches. Never used in production.

### Forwarder launch

1. Listen on vsock `CONFIG_PORT`, `PROXY_PORT`, `LOG_PORT`.
2. `nitro-cli run-enclave --eif-path <eif> --cpu-count <n> --memory <mib> --enclave-cid <cid>`.
3. Probe vsock `<cid>:<port>` until accepted, then open the TCP listeners.
4. Poll `nitro-cli describe-enclaves`; enclave gone → exit 1.
5. SIGINT / SIGTERM → close listeners, send `STOP`, wait up to 30 s for the enclave to be gone, else `nitro-cli terminate-enclave`; exit 0. `terminate-enclave` failing because the enclave ended by itself in the meantime is a clean stop; failing with the enclave still running → exit 1.
6. SIGINT / SIGTERM during steps 2–3 → the launch is given up at once: `terminate-enclave` (or `SIGTERM` to the `mock` child), exit 1. It does not wait for the start timeout.

| Default | Value |
| --- | --- |
| Memory | 2048 MiB |
| CPUs | 2 |
| CID | 16 |

### Platform

| Method | Implementation |
| --- | --- |
| `listen` | vsock listen on `port`; accept only from parent CID 3. `host` ignored. |
| `dial` | vsock connect to CID 3 `PROXY_PORT`, `CONNECT` handshake |
| `dialDatagram` | vsock connect to CID 3 `PROXY_PORT`, `UDP` handshake, framed datagrams |
| `attest` | `/dev/nsm` ioctl `Attestation{public_key, nonce}` → COSE_Sign1 document, format `nitro-cose` |

Entropy: seed from NSM `GetRandom` at start.

### Native dependency (Q7)

Node lacks `AF_VSOCK` and NSM ioctl. Options:

| Option | Pro | Con |
| --- | --- | --- |
| N-API addon: vsock connect/listen + NSM attest/random | One artifact, no extra processes, small | Native build in image |
| `socat` vsock↔TCP shims + separate NSM helper binary | No addon | More processes, more moving parts in TEE |

### Parent instance requirements

- Nitro-capable instance type, enclave support enabled.
- `nitro-cli` + allocator service installed; hugepage memory reserved ≥ enclave memory.
- Instance role: `kms:Decrypt` on bundle key; read on bundle location. Its ARN is PCR3, pinned in the key policy (05a).
- The forwarder reads the instance-role credentials from the metadata service and passes them in `LaunchConfig`. The signer never asks for the metadata service.
