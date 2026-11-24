import type net from "node:net";
import {describe, expect, it} from "vitest";
import * as vsock from "../src/vsock.js";

const PORT = 52_717;

/** True when the kernel has the `vsock_loopback` transport (`modprobe vsock_loopback`). */
async function hasLoopback(): Promise<boolean> {
  try {
    const server = vsock.listen(PORT + 1, vsock.CID_LOCAL);
    try {
      const socket = await vsock.connect(vsock.CID_LOCAL, PORT + 1);
      socket.destroy();
      return true;
    } finally {
      await server.close();
    }
  } catch {
    return false;
  }
}

const loopback = await hasLoopback();

describe("vsock", () => {
  it("validates cid and port", async () => {
    expect(() => vsock.listen(-1)).toThrow();
    expect(() => vsock.listen(2 ** 32)).toThrow();
    expect(() => vsock.listen(1.5)).toThrow();
    await expect(vsock.connect(-1, 1)).rejects.toThrow();
  });

  it.runIf(loopback)("has freed the port when close resolves", async () => {
    // The listening socket is closed by the accept thread, not by `close` itself
    for (let i = 0; i < 300; i++) {
      const server = vsock.listen(PORT + 2, vsock.CID_LOCAL);
      if (i % 3 === 0) {
        // With a connection accepted and still open
        const accepted = new Promise<net.Socket>((resolve) => server.once("connection", resolve));
        const client = await vsock.connect(vsock.CID_LOCAL, PORT + 2);
        (await accepted).destroy();
        client.destroy();
      }
      await server.close();
    }
  });

  it.runIf(loopback)("connects and listens over the loopback transport", async () => {
    const server = vsock.listen(PORT, vsock.CID_LOCAL);
    try {
      server.on("connection", (socket) => socket.pipe(socket));
      const client = await vsock.connect(vsock.CID_LOCAL, PORT);
      client.end("over vsock");
      const chunks: Buffer[] = [];
      for await (const chunk of client as net.Socket) chunks.push(chunk as Buffer);
      expect(Buffer.concat(chunks).toString()).toBe("over vsock");
    } finally {
      await server.close();
    }
  });

  it.runIf(loopback)("rejects when nothing listens on the port", async () => {
    await expect(vsock.connect(vsock.CID_LOCAL, PORT + 2)).rejects.toThrow(/ConnectionRefused|ConnectionReset/);
  });

  it.runIf(loopback)("throws when the port is in use", async () => {
    const server = vsock.listen(PORT + 3, vsock.CID_LOCAL);
    try {
      expect(() => vsock.listen(PORT + 3, vsock.CID_LOCAL)).toThrow("AddressInUse");
    } finally {
      await server.close();
    }
  });
});
