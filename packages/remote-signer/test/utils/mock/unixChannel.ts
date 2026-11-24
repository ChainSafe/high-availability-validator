import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import type {Duplex} from "node:stream";
import {Channel, ChannelServer, ChannelSide} from "../../../src/forwarder/channel.js";

/**
 * A channel for tests: one unix socket per port in a directory both processes can reach,
 * `<dir>/<side>-<port>.sock`. Takes the place of vsock, so the forwarder runs without Nitro.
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
