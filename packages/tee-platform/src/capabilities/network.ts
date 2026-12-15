import type {Duplex} from "node:stream";

export interface Listener {
  /** Raw inbound byte streams. The caller layers TLS on top. Ends when the listener closes. */
  connections: AsyncIterable<Duplex>;
  /** Port actually bound (differs from the requested one when that was 0). */
  port: number;
  /** Stop accepting. Connections already handed out stay open. */
  close(): Promise<void>;
}

/**
 * One UDP association with a single remote address. Datagrams are dropped, delayed, duplicated
 * and forged; inside a TEE the host does all four at will.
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

/**
 * Untrusted byte transport on every platform. Callers layer TLS and authenticate peers
 * themselves. Native where the TEE has sockets; bridged through the host where it has none.
 */
export interface PlatformNetwork {
  listen(port: number, host?: string): Promise<Listener>;
  dial(host: string, port: number): Promise<Duplex>;
  dialDatagram(host: string, port: number): Promise<DatagramSocket>;
}
