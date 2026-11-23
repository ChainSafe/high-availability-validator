import {afterEach, describe, expect, it} from "vitest";
import {VsockChannel} from "../../../src/forwarder/channel.js";
import {Forwarder} from "../../../src/forwarder/forwarder.js";
import {Launched, Launcher} from "../../../src/forwarder/launcher.js";
import {CONFIG_PORT, LOG_PORT, readFrame} from "../../../src/forwarder/protocol.js";
import {ForwardedPlatform} from "../../../src/platform/forwarded.js";
import {NativeNitro, loadNativeNitro} from "../../../src/platform/nitro.js";
import {
  connectTcp,
  datagramRoundTrip,
  roundTrip,
  startEchoServer,
  startUdpEchoServer,
  testEnclaveLaunchConfig,
} from "../../utils/forwarder.js";
import {testLogger} from "../../utils/node.js";

// The forwarder and the signer's platform over real AF_VSOCK sockets, through the native addon.
// Needs Linux, the built addon and the kernel's `vsock_loopback` transport; skipped otherwise.
// Both ends use the loopback CID: an enclave is the only place where they differ.

const CID_LOCAL = 1;
const API_PORT = 19000;

async function loadLoopback(): Promise<NativeNitro | null> {
  if (process.platform !== "linux") return null;
  let native: NativeNitro;
  try {
    native = await loadNativeNitro();
  } catch {
    return null;
  }
  try {
    const server = native.vsock.listen(API_PORT + 1);
    try {
      (await native.vsock.connect(CID_LOCAL, API_PORT + 1)).destroy();
      return native;
    } finally {
      await server.close();
    }
  } catch {
    return null;
  }
}

const native = await loadLoopback();

describe.runIf(native !== null)("VsockChannel over vsock loopback", () => {
  // The body is collected even when the suite is skipped: no addon is loaded then
  const vsock = native?.vsock as NativeNitro["vsock"];
  let forwarder: Forwarder | undefined;

  afterEach(async () => {
    await forwarder?.stop();
    forwarder = undefined;
  });

  /** The signer: an echo server on the signer's vsock API port */
  class EchoSigner implements Launcher {
    async start(): Promise<Launched> {
      const server = await new VsockChannel(vsock, CID_LOCAL).listen(API_PORT);
      server.onConnection = (connection) => {
        connection.on("error", () => {});
        connection.pipe(connection);
      };
      let resolveExit: (code: number) => void = () => {};
      const exited = new Promise<number>((resolve) => {
        resolveExit = resolve;
      });
      return {
        exited,
        stop: async () => {
          await server.close();
          resolveExit(0);
        },
      };
    }
  }

  it("launches, hands over the config, and forwards in both directions", async () => {
    const echo = await startEchoServer();
    const launch = testEnclaveLaunchConfig({tee: "nitro", api: {port: API_PORT}});
    forwarder = await Forwarder.start({
      channel: new VsockChannel(vsock, CID_LOCAL),
      launcher: new EchoSigner(),
      launch,
      api: {host: "127.0.0.1", port: 0},
      metrics: {enabled: false, host: "127.0.0.1", port: 0},
      allow: new Set([`127.0.0.1:${echo.port}`]),
      logger: testLogger,
      onSignerLog: () => {},
    });

    const signerSide = new VsockChannel(vsock, CID_LOCAL);
    expect(await readFrame(await signerSide.connect(CONFIG_PORT), 1024 * 1024, 2000)).toEqual(launch);

    // Inbound: TCP client → forwarder → vsock → signer
    const client = await connectTcp(forwarder.apiPort);
    expect(await roundTrip(client, "inbound")).toBe("inbound");
    client.destroy();

    // Outbound: signer → vsock → forwarder → TCP destination
    const platform = new ForwardedPlatform("nitro", signerSide, async () => ({format: "none", data: new Uint8Array()}));
    const stream = await platform.dial("127.0.0.1", echo.port);
    expect(await roundTrip(stream, "outbound")).toBe("outbound");
    stream.destroy();
    await expect(platform.dial("127.0.0.1", 1)).rejects.toThrow("destination is not allowed");

    await echo.close();
  });

  it("relays datagrams and delivers the stop request", async () => {
    const logged: string[] = [];
    const udp = await startUdpEchoServer();
    forwarder = await Forwarder.start({
      channel: new VsockChannel(vsock, CID_LOCAL),
      launcher: new EchoSigner(),
      launch: testEnclaveLaunchConfig({tee: "nitro", api: {port: API_PORT}}),
      api: {host: "127.0.0.1", port: 0},
      metrics: {enabled: false, host: "127.0.0.1", port: 0},
      allow: new Set([`127.0.0.1:${udp.port}/udp`]),
      logger: testLogger,
      onSignerLog: (chunk) => logged.push(chunk.toString()),
    });
    const signerSide = new VsockChannel(vsock, CID_LOCAL);
    const platform = new ForwardedPlatform("nitro", signerSide, async () => ({format: "none", data: new Uint8Array()}));

    const socket = await platform.dialDatagram("127.0.0.1", udp.port);
    expect(await datagramRoundTrip(socket, "over vsock")).toBe("over vsock");
    const large = Buffer.alloc(1400, 5);
    const reply = new Promise<Buffer>((resolve) => {
      socket.onMessage = (data) => resolve(Buffer.from(data));
    });
    socket.send(large);
    expect((await reply).equals(large)).toBe(true);
    socket.close();
    // Allowed for UDP only
    await expect(platform.dial("127.0.0.1", udp.port)).rejects.toThrow("destination is not allowed");

    const log = await signerSide.connect(LOG_PORT);
    const stopRequest = new Promise<string>((resolve) => log.once("data", (data: Buffer) => resolve(data.toString())));
    log.write("ready\n");
    // The forwarder can only ask over a log connection it has accepted
    await expect.poll(() => logged.join("")).toBe("ready\n");
    const stopping = forwarder.stop();
    forwarder = undefined;
    expect(await stopRequest).toBe("STOP\n");
    await stopping;
    log.destroy();
    await udp.close();
  });

  it("moves more than the socket buffers hold through an outbound stream", async () => {
    const echo = await startEchoServer();
    forwarder = await Forwarder.start({
      channel: new VsockChannel(vsock, CID_LOCAL),
      launcher: new EchoSigner(),
      launch: testEnclaveLaunchConfig({tee: "nitro", api: {port: API_PORT}}),
      api: {host: "127.0.0.1", port: 0},
      metrics: {enabled: false, host: "127.0.0.1", port: 0},
      allow: new Set([`127.0.0.1:${echo.port}`]),
      logger: testLogger,
      onSignerLog: () => {},
    });
    const platform = new ForwardedPlatform("nitro", new VsockChannel(vsock, CID_LOCAL), async () => ({
      format: "none",
      data: new Uint8Array(),
    }));
    const stream = await platform.dial("127.0.0.1", echo.port);
    const sent = Buffer.alloc(8 * 1024 * 1024);
    for (let i = 0; i < sent.length; i++) sent[i] = (i * 31) & 0xff;
    const received = new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let length = 0;
      stream.on("error", reject);
      stream.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        length += chunk.length;
        if (length >= sent.length) resolve(Buffer.concat(chunks));
      });
    });
    stream.write(sent);
    expect((await received).equals(sent)).toBe(true);
    stream.destroy();
    await echo.close();
  });
});
