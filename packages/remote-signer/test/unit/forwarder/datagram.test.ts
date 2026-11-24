import dgram from "node:dgram";
import {PassThrough} from "node:stream";
import {describe, expect, it} from "vitest";
import {MAX_DATAGRAM_BYTES, datagramsOverStream, dialUdp, encodeDatagram} from "../../../src/forwarder/datagram.js";
import {datagramRoundTrip, startUdpEchoServer} from "../../utils/forwarder.js";

/** A duplex whose written bytes are read back by `far`, and the reverse */
function streamPair(): {near: PassThrough; feed: (bytes: Uint8Array) => void; written: Buffer[]} {
  const written: Buffer[] = [];
  const near = new PassThrough();
  const originalWrite = near.write.bind(near);
  let feeding = false;
  // Bytes the test feeds are what the peer sent; everything else is what this side wrote
  near.write = ((chunk: Buffer, ...rest: unknown[]) => {
    if (feeding) return (originalWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
    written.push(Buffer.from(chunk));
    return true;
  }) as typeof near.write;
  return {
    near,
    written,
    feed: (bytes) => {
      feeding = true;
      originalWrite(bytes);
      feeding = false;
    },
  };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe("datagram framing", () => {
  it("frames a datagram as a 2-byte length and its bytes", () => {
    expect(encodeDatagram(Buffer.from("abc"))).toEqual(Buffer.from([0, 3, 0x61, 0x62, 0x63]));
    expect(encodeDatagram(new Uint8Array(0))).toEqual(Buffer.from([0, 0]));
    expect(encodeDatagram(new Uint8Array(MAX_DATAGRAM_BYTES)).length).toBe(MAX_DATAGRAM_BYTES + 2);
    expect(() => encodeDatagram(new Uint8Array(MAX_DATAGRAM_BYTES + 1))).toThrow("too large");
  });

  it("delivers each frame once, however the stream cuts the bytes", async () => {
    const frames = Buffer.concat([
      encodeDatagram(Buffer.from("first")),
      encodeDatagram(new Uint8Array(0)),
      encodeDatagram(Buffer.alloc(3000, 7)),
      encodeDatagram(Buffer.from("last")),
    ]);
    for (const size of [1, 2, 3, 7, 1024, frames.length]) {
      const {near, feed} = streamPair();
      const socket = datagramsOverStream(near);
      const messages: Buffer[] = [];
      socket.onMessage = (data) => messages.push(Buffer.from(data));
      for (let offset = 0; offset < frames.length; offset += size) feed(frames.subarray(offset, offset + size));
      await tick();
      expect(messages.map((m) => m.length)).toEqual([5, 0, 3000, 4]);
      expect(messages[0].toString()).toBe("first");
      expect(messages[2].every((byte) => byte === 7)).toBe(true);
      expect(messages[3].toString()).toBe("last");
      socket.close();
    }
  });

  it("holds an incomplete frame back", async () => {
    const {near, feed} = streamPair();
    const socket = datagramsOverStream(near);
    const messages: Buffer[] = [];
    socket.onMessage = (data) => messages.push(Buffer.from(data));
    feed(encodeDatagram(Buffer.from("whole")).subarray(0, 6));
    await tick();
    expect(messages).toEqual([]);
    socket.close();
  });

  it("writes one frame per datagram sent", () => {
    const {near, written} = streamPair();
    const socket = datagramsOverStream(near);
    socket.send(Buffer.from("a"));
    socket.send(Buffer.from("bc"));
    expect(Buffer.concat(written)).toEqual(Buffer.from([0, 1, 0x61, 0, 2, 0x62, 0x63]));
    expect(() => socket.send(new Uint8Array(MAX_DATAGRAM_BYTES + 1))).toThrow("too large");
    socket.close();
  });

  it("drops datagrams while the stream is not being drained", () => {
    const near = new PassThrough({highWaterMark: 16});
    const socket = datagramsOverStream(near);
    near.pause();
    const datagram = Buffer.alloc(60_000);
    // Nobody reads `near`: its buffer only grows until the limit, then datagrams are dropped
    for (let i = 0; i < 100; i++) socket.send(datagram);
    expect(near.writableLength + near.readableLength).toBeLessThan(2 * 1024 * 1024);
    socket.close();
  });

  it("reports the end of the stream once, and not after its own close", async () => {
    const ended = streamPair();
    const socket = datagramsOverStream(ended.near);
    let closes = 0;
    socket.onClose = () => closes++;
    ended.near.destroy(new Error("reset"));
    await tick();
    await tick();
    expect(closes).toBe(1);
    socket.send(Buffer.from("dropped"));
    expect(ended.written).toEqual([]);

    const own = streamPair();
    const closedByCaller = datagramsOverStream(own.near);
    let ownCloses = 0;
    closedByCaller.onClose = () => ownCloses++;
    closedByCaller.close();
    await tick();
    await tick();
    expect(ownCloses).toBe(0);
    expect(own.near.destroyed).toBe(true);
  });

  it("reports a stream that had already ended or closed when it was handed over", async () => {
    for (const how of ["ended", "destroyed"]) {
      const {near} = streamPair();
      if (how === "ended") {
        near.end();
        near.resume();
        await expect.poll(() => near.readableEnded).toBe(true);
      } else {
        near.destroy();
      }
      // Neither "end" nor "close" comes again
      await tick();
      const socket = datagramsOverStream(near);
      let closes = 0;
      socket.onClose = () => closes++;
      await tick();
      expect(closes, how).toBe(1);
      expect(near.destroyed, how).toBe(true);
    }
  });
});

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
