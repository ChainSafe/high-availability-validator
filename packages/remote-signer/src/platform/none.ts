import net from "node:net";
import type {Duplex} from "node:stream";
import {dialUdp} from "../forwarder/datagram.js";
import {AttestOptions, DatagramSocket, Evidence, Listener, TeePlatform} from "./interface.js";

/** `--tee none`: a plain process on a trusted host. Streams are TCP sockets. */
export class NonePlatform implements TeePlatform {
  readonly name = "none";
  readonly hostTrusted = true;

  async listen(port: number, host: string): Promise<Listener> {
    const queue = new ConnectionQueue();
    const server = net.createServer((socket) => queue.push(socket));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        resolve();
      });
    });
    // After a successful listen an accept error must not crash the process as an unhandled event
    server.on("error", () => {});
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Listener has no TCP address");
    return {
      connections: queue,
      port: address.port,
      close: () =>
        new Promise<void>((resolve) => {
          queue.end();
          // The callback waits for open connections; their owner closes them
          server.close();
          resolve();
        }),
    };
  }

  dial(host: string, port: number): Promise<Duplex> {
    return new Promise((resolve, reject) => {
      const socket = net.connect({host, port});
      socket.once("error", reject);
      socket.once("connect", () => {
        socket.off("error", reject);
        resolve(socket);
      });
    });
  }

  dialDatagram(host: string, port: number): Promise<DatagramSocket> {
    return dialUdp(host, port);
  }

  async attest(_opts: AttestOptions): Promise<Evidence> {
    throw new Error("Platform none has no attestation");
  }
}

/** Unbounded hand-off from an accept callback to one `for await` consumer */
export class ConnectionQueue implements AsyncIterable<Duplex> {
  private readonly items: Duplex[] = [];
  private waiter: ((result: IteratorResult<Duplex>) => void) | null = null;
  private ended = false;

  push(connection: Duplex): void {
    if (this.ended) {
      connection.destroy();
      return;
    }
    if (this.waiter !== null) {
      const waiter = this.waiter;
      this.waiter = null;
      waiter({value: connection, done: false});
    } else {
      this.items.push(connection);
    }
  }

  /** Destroys connections nobody took and ends the iteration */
  end(): void {
    this.ended = true;
    for (const connection of this.items.splice(0)) connection.destroy();
    if (this.waiter !== null) {
      const waiter = this.waiter;
      this.waiter = null;
      waiter({value: undefined, done: true});
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<Duplex> {
    return {
      next: (): Promise<IteratorResult<Duplex>> => {
        const item = this.items.shift();
        if (item !== undefined) return Promise.resolve({value: item, done: false});
        if (this.ended) return Promise.resolve({value: undefined, done: true});
        if (this.waiter !== null) return Promise.reject(new Error("ConnectionQueue has one consumer"));
        return new Promise((resolve) => {
          this.waiter = resolve;
        });
      },
    };
  }
}
