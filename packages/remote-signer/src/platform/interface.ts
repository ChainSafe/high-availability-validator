import type {Duplex} from "node:stream";

// The seam every byte of signer network I/O crosses (05). Outside a TEE it is plain TCP;
// inside one the streams are tunnelled through the host and are untrusted transport.

/**
 * Platforms on which the host and its disk are trusted: `none` by the operator's decision, and
 * `mock`, which has no isolation at all and exists for tests. Everything else is a real TEE.
 */
export function isHostTrusted(tee: string): boolean {
  return tee === "none" || tee === "mock";
}

export interface Listener {
  /** Raw inbound byte streams. The API server layers TLS on top. Ends when the listener closes. */
  connections: AsyncIterable<Duplex>;
  /** Port actually bound (differs from the requested one when that was 0) */
  port: number;
  /** Stop accepting. Connections already handed out stay open. */
  close(): Promise<void>;
}

export interface Evidence {
  /** "nitro-cose" | "mock" | ... */
  format: string;
  data: Uint8Array;
}

export interface AttestOptions {
  /** Key the verifier should encrypt to */
  publicKey?: Uint8Array;
  nonce?: Uint8Array;
}

/**
 * One UDP association with a single remote address. Untrusted transport, as UDP is: datagrams
 * are dropped, delayed, duplicated and forged, and inside a TEE the host does all four at will.
 */
export interface DatagramSocket {
  /** Best effort. Throws only for a datagram no UDP socket could carry. */
  send(data: Uint8Array): void;
  /** Called for each datagram from the peer. Assign before the first `send`. */
  onMessage: (data: Uint8Array) => void;
  /** Called at most once, when the association fails or the far side ends it. Not after `close`. */
  onClose: (error?: Error) => void;
  close(): void;
}

export interface TeePlatform {
  name: string;
  listen(port: number, host: string): Promise<Listener>;
  /** Raw outbound TCP. The caller layers TLS on top and verifies the server itself. */
  dial(host: string, port: number): Promise<Duplex>;
  /** Outbound UDP to one address. The caller authenticates every datagram itself (08: NTS). */
  dialDatagram(host: string, port: number): Promise<DatagramSocket>;
  /** Throws if the platform has no attestation */
  attest(opts: AttestOptions): Promise<Evidence>;
}
