import dgram from "node:dgram";
import {describe, expect, it} from "vitest";
import {dialUdp} from "../../../src/forwarder/datagram.js";
import {datagramRoundTrip, startUdpEchoServer} from "../../utils/forwarder.js";

describe("dialUdp", () => {
  it("exchanges datagrams with the address it dialled", async () => {
    const echo = await startUdpEchoServer();
    const socket = await dialUdp("127.0.0.1", echo.port);
    expect(await datagramRoundTrip(socket, "ping")).toBe("ping");
    socket.close();
    await echo.close();
  });

  it("does not deliver a datagram from another address", async () => {
    const echo = await startUdpEchoServer();
    const socket = await dialUdp("127.0.0.1", echo.port);
    expect(await datagramRoundTrip(socket, "hello")).toBe("hello");
    const seen: string[] = [];
    socket.onMessage = (data) => seen.push(Buffer.from(data).toString());

    // Someone else on the network sends to the association's own port
    const stranger = dgram.createSocket("udp4");
    await new Promise<void>((resolve, reject) =>
      stranger.send(Buffer.from("forged"), echo.senders[0], "127.0.0.1", (error) => (error ? reject(error) : resolve()))
    );
    // The echo server is the dialled address: its datagrams still arrive, and arrive after the forged one
    socket.send(Buffer.from("again"));
    await new Promise<void>((resolve) => {
      const poll = setInterval(() => {
        if (seen.includes("again")) {
          clearInterval(poll);
          resolve();
        }
      }, 5);
    });
    expect(seen).toEqual(["again"]);
    stranger.close();
    socket.close();
    await echo.close();
  });

  it("reports a destination that refuses the datagrams, once", async () => {
    const echo = await startUdpEchoServer();
    await echo.close();
    const socket = await dialUdp("127.0.0.1", echo.port);
    const closes: (Error | undefined)[] = [];
    socket.onClose = (error) => closes.push(error);
    // The refusal (ICMP) comes back on a later send (Linux) or as a socket error (macOS)
    socket.send(Buffer.from("x"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    socket.send(Buffer.from("y"));
    await expect.poll(() => closes.length, {timeout: 2000}).toBe(1);
    expect(closes[0]).toBeInstanceOf(Error);
    socket.send(Buffer.from("z"));
    socket.close();
    expect(closes).toHaveLength(1);
  });

  it("rejects a name that does not resolve", async () => {
    await expect(dialUdp("does-not-exist.invalid", 123)).rejects.toThrow();
  });
});
