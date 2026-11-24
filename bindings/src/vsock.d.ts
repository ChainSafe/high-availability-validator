import type {Socket} from "node:net";
import type {Server} from "./sockets.js";

/** Linux builds only. Connections also require an available vsock transport. */
export declare const supported: boolean;

/** Any address: binds a listener to every local CID. */
export declare const CID_ANY: number;
export declare const CID_HYPERVISOR: number;
/** Loopback, when the kernel's `vsock_loopback` transport is loaded. */
export declare const CID_LOCAL: number;
export declare const CID_HOST: number;

/**
 * Connects to `(cid, port)`.
 *
 * The returned socket is a unix socket bridged to the vsock connection inside the addon;
 * it behaves as any `net.Socket`, including under `tls.connect({socket})`.
 * Data sockets use `allowHalfOpen: true`: callers must end or destroy their writable side.
 *
 * Rejects with an `Error` whose message names the failure: `Unsupported`,
 * `ConnectionRefused`, `ConnectionReset`, `TimedOut`, `AddressNotAvailable`,
 * `NetworkUnreachable`, `PermissionDenied`, `SystemResources`, `Interrupted`, `Unexpected`.
 */
export declare function connect(cid: number, port: number): Promise<Socket>;

/**
 * Listens on `(cid, port)`. Throws with the same failure names as `connect`, plus
 * `AddressInUse`.
 * Accepted sockets also use `allowHalfOpen: true`.
 */
export declare function listen(port: number, cid?: number): Server;

export {Server};
