import dgram from "node:dgram";
import dns from "node:dns";
import net from "node:net";
import type {Duplex} from "node:stream";

// Everything an NTS time source sends or receives crosses this seam. The transport is never
// trusted: TLS authenticates the key exchange, NTS authenticates every NTP reply.

/** One UDP association with a single remote address. Untrusted transport: may drop, delay, duplicate, forge. */
export interface DatagramSocket {
  /** Best effort, like UDP */
  send(data: Uint8Array): void;
  /** Called per datagram from the peer. Assign before the first send. */
  onMessage: (data: Uint8Array) => void;
  /** Called at most once when the association fails or ends */
  onClose: (error?: Error) => void;
  close(): void;
}

export interface NtsTransport {
  /** Raw TCP. The adapter layers TLS 1.3 on top and verifies the server itself. */
  dial(host: string, port: number): Promise<Duplex>;
  dialDatagram(host: string, port: number): Promise<DatagramSocket>;
}

export interface NodeNtsTransportOptions {
  /** Address family used to resolve names. Default: the resolver's first answer. */
  family?: 4 | 6;
  /** Default 10000 ms */
  connectTimeoutMs?: number;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
/** One entry per configured server name; a handful per process */
const MAX_PINNED_HOSTS = 64;

/**
 * Direct sockets, for a trusted host and for tests. A name keeps the address its last TCP
 * connection used, so NTP goes to "the same IP address as the NTS-KE server" (RFC 8915 4.1.7)
 * when the key exchange names no other server.
 */
export class NodeNtsTransport implements NtsTransport {
  private readonly family: 4 | 6 | undefined;
  private readonly connectTimeoutMs: number;
  private readonly pinned = new Map<string, string>();

  constructor(opts: NodeNtsTransportOptions = {}) {
    this.family = opts.family;
    this.connectTimeoutMs = opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  }

  async dial(host: string, port: number): Promise<Duplex> {
    const address = await this.resolve(host);
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const connecting = net.connect({host: address, port});
      connecting.setTimeout(this.connectTimeoutMs, () => connecting.destroy(new Error("TCP connection timed out")));
      connecting.once("error", reject);
      connecting.once("connect", () => {
        connecting.off("error", reject);
        connecting.setTimeout(0);
        resolve(connecting);
      });
    });
    if (!this.pinned.has(host) && this.pinned.size >= MAX_PINNED_HOSTS) this.pinned.clear();
    this.pinned.set(host, address);
    return socket;
  }

  async dialDatagram(host: string, port: number): Promise<DatagramSocket> {
    const address = this.pinned.get(host) ?? (await this.resolve(host));
    const socket = dgram.createSocket(net.isIPv6(address) ? "udp6" : "udp4");
    let closed = false;
    const datagrams: DatagramSocket = {
      send: (data) => {
        // With a callback, `dgram` reports a send error here and not as an "error" event. Linux
        // reports a refused port (ICMP) on the next send; macOS on the socket.
        if (!closed) socket.send(data, (error) => error !== null && finish(error));
      },
      onMessage: () => {},
      onClose: () => {},
      close: () => finish(),
    };
    const finish = (error?: Error): void => {
      if (closed) return;
      closed = true;
      socket.close();
      datagrams.onClose(error);
    };
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.connect(port, address, () => {
        socket.off("error", reject);
        resolve();
      });
    }).catch((error: unknown) => {
      socket.close();
      throw error;
    });
    // Connected: the kernel drops datagrams from every other address and port
    socket.on("message", (message) => {
      if (!closed) datagrams.onMessage(message);
    });
    socket.on("error", (error) => finish(error));
    return datagrams;
  }

  private async resolve(host: string): Promise<string> {
    if (net.isIP(host) !== 0) return host;
    const {address} = await dns.promises.lookup(host, this.family === undefined ? {} : {family: this.family});
    return address;
  }
}
