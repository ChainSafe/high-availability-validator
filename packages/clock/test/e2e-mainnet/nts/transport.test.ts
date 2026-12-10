import dgram from "node:dgram";
import net from "node:net";
import {afterEach, describe, expect, it} from "vitest";
import {NodeNtsTransport} from "../../../src/index.js";

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function udpEcho(): Promise<{port: number; seen: Buffer[]; clientPorts: number[]; socket: dgram.Socket}> {
  const socket = dgram.createSocket("udp4");
  const seen: Buffer[] = [];
  const clientPorts: number[] = [];
  socket.on("message", (message, from) => {
    seen.push(message);
    clientPorts.push(from.port);
    socket.send(Buffer.concat([Buffer.from("echo:"), message]), from.port, from.address);
  });
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
  closers.push(() => socket.close());
  return {port: socket.address().port, seen, clientPorts, socket};
}

describe("NodeNtsTransport", () => {
  it("dials TCP", async () => {
    const server = net.createServer((socket) => socket.end("hello"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => server.close());
    const transport = new NodeNtsTransport();
    const stream = await transport.dial("127.0.0.1", (server.address() as net.AddressInfo).port);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe("hello");
  });

  it("rejects when nothing listens", async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as net.AddressInfo).port;
    await new Promise((resolve) => server.close(resolve));
    await expect(new NodeNtsTransport().dial("127.0.0.1", port)).rejects.toThrow();
  });

  it("exchanges datagrams with one peer and drops everyone else's", async () => {
    const echo = await udpEcho();
    const transport = new NodeNtsTransport({family: 4});
    const socket = await transport.dialDatagram("localhost", echo.port);
    const received: string[] = [];
    let closed = 0;
    socket.onMessage = (data) => received.push(Buffer.from(data).toString());
    socket.onClose = () => closed++;
    socket.send(Buffer.from("one"));
    await expect.poll(() => received).toEqual(["echo:one"]);

    // Another local socket cannot inject into the association
    const stranger = dgram.createSocket("udp4");
    closers.push(() => stranger.close());
    await new Promise<void>((resolve) =>
      stranger.send(Buffer.from("forged"), echo.clientPorts[0], "127.0.0.1", () => resolve())
    );
    socket.send(Buffer.from("two"));
    await expect.poll(() => received.length).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(received).toEqual(["echo:one", "echo:two"]);

    socket.close();
    socket.close();
    expect(closed).toBe(1);
    socket.send(Buffer.from("after close"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(echo.seen).toHaveLength(2);
  });

  it("reports a refused association once", async () => {
    const echo = await udpEcho();
    const port = echo.port;
    await new Promise<void>((resolve) => echo.socket.close(() => resolve()));
    closers.length = 0;
    const socket = await new NodeNtsTransport().dialDatagram("127.0.0.1", port);
    const errors: (Error | undefined)[] = [];
    socket.onClose = (error) => errors.push(error);
    socket.send(Buffer.from("x"));
    socket.send(Buffer.from("y"));
    // The ICMP port-unreachable comes back on a connected socket: on the next send (Linux) or
    // as a socket error (macOS)
    await expect.poll(() => errors.length, {timeout: 2000}).toBe(1);
    expect(errors[0]).toBeInstanceOf(Error);
    socket.close();
    expect(errors).toHaveLength(1);
  });
});
