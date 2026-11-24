import {randomBytes} from "node:crypto";
import {once} from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import bindings from "../src/bindings.js";
import {Server, adoptSocket} from "../src/sockets.js";

// The addon's unix-path entry points run the same bridge and listener as vsock, so the
// wrapper is covered on hosts without a vsock transport.
type NativeVsock = Record<"CONTROL_MESSAGE_SIZE", number> & {
  testing: {connectUnix(path: string): Promise<number>; listenUnix(path: string): number};
};
const native = (bindings as unknown as {vsock: NativeVsock}).vsock;

async function readAll(socket: net.Socket): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of socket) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

describe("sockets", () => {
  let dir: string;
  let socketPath: string;
  const cleanup: (() => unknown)[] = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "hav-"));
    socketPath = path.join(dir, "s");
  });

  afterEach(async () => {
    for (const fn of cleanup.splice(0)) await fn();
    fs.rmSync(dir, {force: true, recursive: true});
  });

  async function plainServer(onConnection: (socket: net.Socket) => void): Promise<net.Server> {
    const server = net.createServer({allowHalfOpen: true}, onConnection);
    server.listen(socketPath);
    await once(server, "listening");
    cleanup.push(() => new Promise((resolve) => server.close(resolve)));
    return server;
  }

  describe("connect", () => {
    it("can reply after the peer half-closes an outbound connection", async () => {
      const {promise: accepted, resolve: accept} = Promise.withResolvers<net.Socket>();
      await plainServer(accept);
      const socket = adoptSocket(await native.testing.connectUnix(socketPath));
      const remote = await accepted;
      try {
        const ended = once(socket, "end");
        socket.resume();
        remote.end("request");
        await ended;
        await new Promise((resolve) => setImmediate(resolve));
        expect(socket.writable).toBe(true);
        socket.end("response");
        expect((await readAll(remote)).toString()).toBe("response");
      } finally {
        socket.destroy();
        remote.destroy();
      }
    });

    it("returns a socket that carries bytes both ways", async () => {
      await plainServer((remote) => remote.pipe(remote));
      const socket = adoptSocket(await native.testing.connectUnix(socketPath));

      const payload = randomBytes(1024 * 1024);
      socket.end(payload);
      expect((await readAll(socket)).equals(payload)).toBe(true);
    });

    it("rejects with the failure name when nothing listens", async () => {
      await expect(native.testing.connectUnix(socketPath)).rejects.toThrow("ConnectionRefused");
    });

    it("closes the descriptor if Node cannot adopt it", async () => {
      await plainServer((remote) => {
        remote.resume();
        remote.on("end", () => remote.end());
      });
      const fd = await native.testing.connectUnix(socketPath);
      // biome-ignore lint/complexity/useArrowFunction: the mock must be constructible with new.
      const socketConstructor = vi.spyOn(net, "Socket").mockImplementation(function () {
        throw new Error("Cannot adopt socket");
      });
      try {
        expect(() => adoptSocket(fd)).toThrow("Cannot adopt socket");
      } finally {
        socketConstructor.mockRestore();
      }
      expect(() => fs.fstatSync(fd)).toThrow(/EBADF/);
    });

    it("ends the remote side when the socket is destroyed", async () => {
      const remoteEnded = new Promise<void>((resolve) => {
        void plainServer((remote) => {
          remote.resume();
          remote.on("end", () => {
            remote.end();
            resolve();
          });
        });
      });
      const socket = adoptSocket(await native.testing.connectUnix(socketPath));
      socket.destroy();
      await remoteEnded;
    });
  });

  describe("Server", () => {
    function listen(): Server {
      const server = new Server(native.testing.listenUnix(socketPath), native.CONTROL_MESSAGE_SIZE);
      cleanup.push(() => server.close());
      return server;
    }

    it("can reply after the peer half-closes an accepted connection", async () => {
      const server = listen();
      const accepted = once(server, "connection") as Promise<[net.Socket]>;
      const client = net.connect(socketPath);
      const [socket] = await accepted;
      try {
        const ended = once(socket, "end");
        socket.resume();
        client.end("request");
        await ended;
        await new Promise((resolve) => setImmediate(resolve));
        expect(socket.writable).toBe(true);
        socket.end("response");
        expect((await readAll(client)).toString()).toBe("response");
      } finally {
        socket.destroy();
        client.destroy();
      }
    });

    it("emits a socket for each accepted connection", async () => {
      const server = listen();
      server.on("connection", (socket) => socket.pipe(socket));

      for (const text of ["one", "two", "three"]) {
        const client = net.connect(socketPath);
        client.end(text);
        expect((await readAll(client)).toString()).toBe(text);
      }
    });

    it("serves connections concurrently", async () => {
      const server = listen();
      server.on("connection", (socket) => socket.pipe(socket));

      const payloads = Array.from({length: 20}, () => randomBytes(64 * 1024));
      const echoed = await Promise.all(
        payloads.map((payload) => {
          const client = net.connect(socketPath);
          client.end(payload);
          return readAll(client);
        })
      );
      for (const [i, payload] of payloads.entries()) expect(echoed[i].equals(payload)).toBe(true);
    });

    it("throws with the failure name when the address is in use", async () => {
      await plainServer((remote) => remote.destroy());
      expect(() => native.testing.listenUnix(socketPath)).toThrow("AddressInUse");
    });

    it("closes connections when there is no connection handler", async () => {
      listen();
      const client = net.connect(socketPath);
      cleanup.push(() => client.destroy());
      expect(await readAll(client)).toHaveLength(0);
    });

    it("waits for the close event on every concurrent close call", async () => {
      const server = listen();
      let closed = false;
      server.on("close", () => {
        closed = true;
      });
      const first = server.close();
      await server.close();
      expect(closed).toBe(true);
      await first;
    });

    it("stops accepting after close and keeps delivered connections open", async () => {
      const server = listen();
      const accepted = once(server, "connection") as Promise<[net.Socket]>;
      const client = net.connect(socketPath);
      const [socket] = await accepted;

      await server.close();
      expect(server.listening).toBe(false);

      socket.end("still open");
      expect((await readAll(client)).toString()).toBe("still open");
      client.destroy();

      // The accept thread notices the close asynchronously.
      await expect
        .poll(
          () =>
            new Promise<string>((resolve) => {
              const probe = net.connect(socketPath);
              probe.on("connect", () => {
                probe.destroy();
                resolve("connected");
              });
              probe.on("error", (e) => resolve((e as NodeJS.ErrnoException).code ?? "error"));
            }),
          {timeout: 2000}
        )
        .toBe("ECONNREFUSED");
    });
  });
});
