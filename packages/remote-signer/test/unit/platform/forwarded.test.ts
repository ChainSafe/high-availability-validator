import fs from "node:fs";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {Forwarder} from "../../../src/forwarder/forwarder.js";
import {ForwardedPlatform} from "../../../src/platform/forwarded.js";
import {NonePlatform} from "../../../src/platform/none.js";
import {
  FakeSigner,
  datagramRoundTrip,
  makeChannelDir,
  roundTrip,
  startEchoServer,
  startTestForwarder,
  startUdpEchoServer,
} from "../../utils/forwarder.js";
import {MOCK_EVIDENCE_FORMAT, createMockPlatform} from "../../utils/mock/platform.js";
import {UnixChannel} from "../../utils/mock/unixChannel.js";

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
    forwarder = await startTestForwarder(dir, new FakeSigner(dir, 9000));
    const stream = await platform.dial("127.0.0.1", echo.port);
    expect(await roundTrip(stream, "hello")).toBe("hello");
    stream.destroy();
    await echo.close();
  });

  it("rejects a dial the forwarder cannot complete", async () => {
    const echo = await startEchoServer();
    await echo.close();
    forwarder = await startTestForwarder(dir, new FakeSigner(dir, 9000));
    await expect(platform.dial("127.0.0.1", echo.port)).rejects.toThrow(
      `Forwarder refused 127.0.0.1:${echo.port}: ERR connect ECONNREFUSED`
    );
  });

  it("exchanges datagrams through the forwarder", async () => {
    const echo = await startUdpEchoServer();
    forwarder = await startTestForwarder(dir, new FakeSigner(dir, 9000));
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

  it("rejects a datagram association the forwarder cannot open", async () => {
    forwarder = await startTestForwarder(dir, new FakeSigner(dir, 9000));
    // RFC 6761: names under .invalid never resolve
    await expect(platform.dialDatagram("no-such-host.invalid", 123)).rejects.toThrow(
      "Forwarder refused no-such-host.invalid:123: ERR getaddrinfo ENOTFOUND"
    );
  });

  it("tells the caller when the forwarder ends a datagram association", async () => {
    const echo = await startUdpEchoServer();
    forwarder = await startTestForwarder(dir, new FakeSigner(dir, 9000));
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

  it("does not trust its host unless it is told to, as only the test platform is", () => {
    const behindForwarder = new ForwardedPlatform("nitro", new UnixChannel(dir, "signer"), platform.attest);
    expect(behindForwarder.hostTrusted).toBe(false);
    expect(platform.hostTrusted).toBe(true);
    expect(new NonePlatform().hostTrusted).toBe(true);
  });
});
