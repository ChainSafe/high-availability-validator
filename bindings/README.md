# @lodestar/native-nitro

Native access to what a signer inside an AWS Nitro enclave cannot reach from Node.js:
`AF_VSOCK` sockets and the Nitro Secure Module (`/dev/nsm`). Implemented in Zig and exposed
through NAPI bindings with [zapi](https://github.com/ChainSafe/zapi).

Linux only (x86_64 and aarch64, glibc and musl). Installation and loading on other
platforms are unsupported. A vsock transport is required for sockets; attestation
requires access to `/dev/nsm` inside a Nitro enclave.

## Usage

```ts
import {nsm, vsock} from "@lodestar/native-nitro";

// Outbound: a net.Socket, usable under tls.connect({socket})
const socket = await vsock.connect(3, 8000);

// Inbound: emits a net.Socket per accepted connection
const server = vsock.listen(9000);
server.on("connection", (socket) => {});
await server.close();

// Attestation document (COSE_Sign1 bytes), unverified and unparsed
const document = await nsm.attest({publicKey, nonce, userData});
```

## Design

| Concern | Choice |
| --- | --- |
| vsock in Node | Node cannot adopt an `AF_VSOCK` descriptor (libuv accepts only `AF_INET`, `AF_INET6`, `AF_UNIX`). Each vsock connection is bridged inside the addon to one end of a unix socket pair; Node adopts the other end as an ordinary `net.Socket`. |
| Bridge | Two blocking threads per connection, one per direction. Copies bytes, never inspects them. Passes half-close on; a destroyed socket ends both directions. |
| Listener | One thread offers a connection descriptor over a control socket. JS duplicates it before acknowledging; the thread closes its copy after the acknowledgment or on shutdown. One outstanding offer bounds pending resources. Closing the control socket stops the listener. |
| NSM | One `ioctl` per request. Request and response are CBOR; the addon implements only the subset the attestation exchange uses and rejects any other response shape. |
| Blocking calls | `connect` and `attest` run on the libuv pool. No NAPI calls are made from addon threads. |

Sources for the protocol constants are cited beside their definitions in `packages-zig/`.

## Layout

```
build.zig, build.zig.zon   # repository root; zbuild manifest
packages-zig/vsock/        # bridge, connect, listen
packages-zig/nsm/          # CBOR subset, attestation request, device ioctl
bindings/napi/             # NAPI bindings
bindings/src/              # JS wrappers and type declarations
bindings/test/             # binding tests (vitest)
```

## Development

Requires Linux and Zig 0.16.0. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm build:native          # bindings/zig-out/lib/bindings.node
pnpm test:native           # binding tests
zig build test:vsock       # Zig unit tests
zig build test:nsm
pnpm lint:zig && pnpm lint:native
```

Cross-compilation from another host is supported with an explicit Linux target:

```sh
zig build build-lib:bindings -Dtarget=aarch64-linux-gnu -Doptimize=ReleaseSafe -Dcpu=baseline --prefix bindings/zig-out
```

Run the resulting addon and tests on Linux. What the tests cover:

| Test | Linux | Linux + `vsock_loopback` | Nitro enclave |
| --- | --- | --- | --- |
| Bridge, listener (over unix sockets) | Yes | Yes | |
| CBOR, attestation encode / decode (NSM API vectors, fake device) | Yes | Yes | |
| JS wrappers (over unix sockets) | Yes | Yes | |
| `AF_VSOCK` connect / listen | | Yes (`modprobe vsock_loopback`) | Not automated |
| `/dev/nsm` `ioctl` | | | Not automated |

## License

Apache-2.0
