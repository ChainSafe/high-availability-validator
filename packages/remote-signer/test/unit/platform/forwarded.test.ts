import fs from "node:fs";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {UnixChannel} from "../../../src/forwarder/channel.js";
import {Forwarder} from "../../../src/forwarder/forwarder.js";
import {ForwardedPlatform} from "../../../src/platform/forwarded.js";
import {isHostTrusted} from "../../../src/platform/interface.js";
import {MOCK_EVIDENCE_FORMAT, createMockPlatform} from "../../../src/platform/mock.js";
import {
  FakeSigner,
  datagramRoundTrip,
  makeChannelDir,
  roundTrip,
  startEchoServer,
  startTestForwarder,
  startUdpEchoServer,
} from "../../utils/forwarder.js";

describe("ForwardedPlatform (mock)", () => {
  let dir: string;
  let platform: ForwardedPlatform;
  let forwarder: Forwarder | undefined;

  beforeEach(() => {
    dir = makeChannelDir();
    platform = createMockPlatform(dir);
  });

  afterEach(async () => {
    await forwarder?.stop();
    forwarder = undefined;
    fs.rmSync(dir, {recursive: true, force: true});
  });

  it("dials through the forwarder", async () => {
    const echo = await startEchoServer();
    forwarder = await startTestForwarder(dir, new FakeSigner(dir, 9000), {
      allow: new Set([`127.0.0.1:${echo.port}`]),
    });
    const stream = await platform.dial("127.0.0.1", echo.port);
    expect(await roundTrip(stream, "hello")).toBe("hello");
    stream.destroy();
    await echo.close();
  });

  it("rejects a dial the forwarder refuses", async () => {
    forwarder = await startTestForwarder(dir, new FakeSigner(dir, 9000));
    await expect(platform.dial("example.com", 443)).rejects.toThrow(
      "Forwarder refused example.com:443: ERR destination is not allowed"
    );
  });

  it("exchanges datagrams through the forwarder", async () => {
    const echo = await startUdpEchoServer();
    forwarder = await startTestForwarder(dir, new FakeSigner(dir, 9000), {
      allow: new Set([`127.0.0.1:${echo.port}/udp`]),
    });
    const socket = await platform.dialDatagram("127.0.0.1", echo.port);
    expect(await datagramRoundTrip(socket, "one")).toBe("one");
    // Boundaries survive the stream: two datagrams stay two
    const replies: string[] = [];
    const both = new Promise<void>((resolve) => {
      socket.onMessage = (data) => {
        replies.push(Buffer.from(data).toString());
        if (replies.length === 2) resolve();
      };
    });
    socket.send(Buffer.from("two"));
    socket.send(Buffer.alloc(0));
    await both;
    expect(replies.sort()).toEqual(["", "two"]);
    socket.close();
    await echo.close();
  });

  it("rejects a datagram association the forwarder refuses", async () => {
    forwarder = await startTestForwarder(dir, new FakeSigner(dir, 9000), {
      // Allowed for TCP only
      allow: new Set(["127.0.0.1:123"]),
    });
    await expect(platform.dialDatagram("127.0.0.1", 123)).rejects.toThrow(
      "Forwarder refused 127.0.0.1:123: ERR destination is not allowed"
    );
  });

  it("tells the caller when the forwarder ends a datagram association", async () => {
    const echo = await startUdpEchoServer();
    forwarder = await startTestForwarder(dir, new FakeSigner(dir, 9000), {
      allow: new Set([`127.0.0.1:${echo.port}/udp`]),
    });
    const socket = await platform.dialDatagram("127.0.0.1", echo.port);
    const closed = new Promise<void>((resolve) => {
      socket.onClose = () => resolve();
    });
    await forwarder.stop();
    forwarder = undefined;
    await closed;
    // Nothing to send to: dropped, not thrown
    socket.send(Buffer.from("late"));
    await echo.close();
  });

  it("rejects a dial when there is no forwarder", async () => {
    await expect(platform.dial("example.com", 443)).rejects.toThrow();
  });

  it("refuses a host that could inject a second line", async () => {
    forwarder = await startTestForwarder(dir, new FakeSigner(dir, 9000));
    await expect(platform.dial("a\nCONNECT b 1", 443)).rejects.toThrow("Invalid proxy request host");
  });

  it("accepts connections on its own ports and ends the iteration on close", async () => {
    const listener = await platform.listen(9100, "ignored");
    expect(listener.port).toBe(9100);
    const accepted = listener.connections[Symbol.asyncIterator]();
    const forwarderSide = new UnixChannel(dir, "forwarder");
    const client = await forwarderSide.connect(9100);
    const server = (await accepted.next()).value;
    server.pipe(server);
    expect(await roundTrip(client, "ping")).toBe("ping");
    client.destroy();
    await listener.close();
    expect((await accepted.next()).done).toBe(true);
    await expect(forwarderSide.connect(9100)).rejects.toThrow();
  });

  it("returns an unsigned mock document that echoes what it was asked to bind", async () => {
    const evidence = await platform.attest({publicKey: new Uint8Array([1, 2]), nonce: new Uint8Array([3])});
    expect(evidence.format).toBe(MOCK_EVIDENCE_FORMAT);
    expect(JSON.parse(new TextDecoder().decode(evidence.data))).toEqual({
      mock: true,
      publicKey: "AQI=",
      nonce: "Aw==",
    });
  });

  it("is a platform whose host is trusted, unlike nitro", () => {
    expect(isHostTrusted("none")).toBe(true);
    expect(isHostTrusted("mock")).toBe(true);
    expect(isHostTrusted("nitro")).toBe(false);
    expect(isHostTrusted("")).toBe(false);
  });
});
