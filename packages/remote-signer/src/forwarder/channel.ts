import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import type {Duplex} from "node:stream";

// The stream transport between the signer and its forwarder (05): vsock on Nitro, unix sockets
// for `mock`. Both ends number their listeners with ports, so everything above is the same code.

export type ChannelSide = "signer" | "forwarder";

export interface ChannelServer {
  /** Called for each accepted connection. Set before the first one can arrive. */
  onConnection: (connection: Duplex) => void;
  /** Stop accepting. Connections already handed out stay open. */
  close(): Promise<void>;
}

export interface Channel {
  /** Listen on one of this side's ports */
  listen(port: number): Promise<ChannelServer>;
  /** Connect to one of the other side's ports. Rejects if nothing listens there. */
  connect(port: number): Promise<Duplex>;
}

/**
 * `mock`: one unix socket per port in a directory both processes can reach,
 * `<dir>/<side>-<port>.sock`.
 */
export class UnixChannel implements Channel {
  constructor(
    private readonly dir: string,
    private readonly side: ChannelSide
  ) {}

  async listen(port: number): Promise<ChannelServer> {
    const socketPath = this.socketPath(this.side, port);
    // Proxied streams carry TLS, whose shutdown is two half-closes
    const server = net.createServer({allowHalfOpen: true});
    const channelServer: ChannelServer = {
      onConnection: (connection) => connection.destroy(),
      close: () =>
        new Promise<void>((resolve) => {
          // The callback waits for open connections; their owner closes them
          server.close();
          fs.rmSync(socketPath, {force: true});
          resolve();
        }),
    };
    server.on("connection", (socket) => channelServer.onConnection(socket));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.off("error", reject);
        resolve();
      });
    });
    // After a successful listen an accept error must not crash the process as an unhandled event
    server.on("error", () => {});
    return channelServer;
  }

  connect(port: number): Promise<Duplex> {
    const peer: ChannelSide = this.side === "signer" ? "forwarder" : "signer";
    return new Promise((resolve, reject) => {
      const socket = net.connect({path: this.socketPath(peer, port), allowHalfOpen: true});
      socket.once("error", reject);
      socket.once("connect", () => {
        socket.off("error", reject);
        resolve(socket);
      });
    });
  }

  private socketPath(side: ChannelSide, port: number): string {
    return path.join(this.dir, `${side}-${port}.sock`);
  }
}

/** The part of `@lodestar/native-nitro`'s `vsock` module a channel uses */
export interface VsockModule {
  connect(cid: number, port: number): Promise<Duplex>;
  listen(port: number): {
    on(event: "connection", listener: (socket: Duplex) => void): unknown;
    on(event: "error", listener: (error: Error) => void): unknown;
    close(): Promise<void>;
  };
}

/** "The CID used by the parent instance is always 3" (05a [A1]) */
export const NITRO_PARENT_CID = 3;

/**
 * `nitro`: vsock. The signer connects to the parent; the forwarder connects to the enclave's
 * CID. Listeners bind every local CID: an enclave's only possible peer is its parent (05a).
 */
export class VsockChannel implements Channel {
  constructor(
    private readonly vsock: VsockModule,
    /** CID of the other side */
    private readonly peerCid: number
  ) {}

  async listen(port: number): Promise<ChannelServer> {
    const server = this.vsock.listen(port);
    const channelServer: ChannelServer = {
      onConnection: (connection) => connection.destroy(),
      close: () => server.close(),
    };
    server.on("connection", (socket) => channelServer.onConnection(socket));
    // The listener closes itself after an error; nothing above can act on it
    server.on("error", () => {});
    return channelServer;
  }

  connect(port: number): Promise<Duplex> {
    return this.vsock.connect(this.peerCid, port);
  }
}

/**
 * Copy bytes both ways until both directions have ended, passing each half-close on.
 * An error, or a close before both directions ended, destroys both.
 */
export function bridge(a: Duplex, b: Duplex): void {
  a.pipe(b);
  b.pipe(a);
  const destroy = (): void => {
    a.destroy();
    b.destroy();
  };
  // A stream that closes after ending in both directions was finished by the pipes. Its peer
  // has been ended too, and may still hold the last bytes: it closes by itself once they are
  // written. Destroying it here would drop them.
  const onClose = (stream: Duplex) => (): void => {
    if (!stream.readableEnded || !stream.writableFinished || stream.errored !== null) destroy();
  };
  a.on("error", destroy);
  b.on("error", destroy);
  a.on("close", onClose(a));
  b.on("close", onClose(b));
}
