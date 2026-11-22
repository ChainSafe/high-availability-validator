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

export interface TeePlatform {
  name: string;
  listen(port: number, host: string): Promise<Listener>;
  /** Raw outbound TCP. The caller layers TLS on top and verifies the server itself. */
  dial(host: string, port: number): Promise<Duplex>;
  /** Throws if the platform has no attestation */
  attest(opts: AttestOptions): Promise<Evidence>;
}
