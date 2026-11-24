import dgram from "node:dgram";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type {Duplex} from "node:stream";
import {ChannelServer} from "../../src/forwarder/channel.js";
import {Forwarder, ForwarderOptions} from "../../src/forwarder/forwarder.js";
import {Launched, Launcher} from "../../src/forwarder/launcher.js";
import {EnclaveLaunchConfig} from "../../src/forwarder/protocol.js";
import {DatagramSocket} from "../../src/platform/interface.js";
import {UnixChannel} from "./mock/unixChannel.js";
import {testLogger} from "./node.js";

/** Short: macOS limits a unix socket path to 104 bytes */
export function makeChannelDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "rs-fwd-"));
}

export function testEnclaveLaunchConfig(overrides: Partial<EnclaveLaunchConfig> = {}): EnclaveLaunchConfig {
  return {
    tee: "mock",
    bundleUris: ["./bundle.json"],
    files: [{uri: "./bundle.json", bytes: Buffer.from("ciphertext").toString("base64")}],
    api: {port: 9000},
    metrics: {enabled: false, port: 8008},
    logLevel: "error",
    history: {enabled: true, retentionDays: 0},
    ...overrides,
  };
}

/**
 * Stands in for the signer: listens on the signer's side of the channel and echoes every byte.
 * `listenAfterMs` delays the listener, as a signer that is still booting.
 */
export class FakeSigner implements Launcher {
  readonly channel: UnixChannel;
  started = false;
  stopped = false;
  /** Grace period the forwarder gave on stop */
  stopGraceMs: number | undefined;
  private server: ChannelServer | undefined;
  private timer: NodeJS.Timeout | undefined;
  private resolveExit: (code: number) => void = () => {};
  private readonly exited = new Promise<number>((resolve) => {
    this.resolveExit = resolve;
  });

  constructor(
    dir: string,
    private readonly port: number,
    private readonly opts: {listenAfterMs?: number; neverListen?: boolean} = {}
  ) {
    this.channel = new UnixChannel(dir, "signer");
  }

  async start(): Promise<Launched> {
    this.started = true;
    if (this.opts.neverListen !== true) {
      this.timer = setTimeout(() => void this.listen(), this.opts.listenAfterMs ?? 0);
    }
    return {
      exited: this.exited,
      stop: async (graceMs) => {
        this.stopped = true;
        this.stopGraceMs = graceMs;
        await this.exit(0);
      },
    };
  }

  /** The signer process ends by itself */
  async exit(code: number): Promise<void> {
    clearTimeout(this.timer);
    await this.server?.close();
    this.resolveExit(code);
  }

  private async listen(): Promise<void> {
    this.server = await this.channel.listen(this.port);
    this.server.onConnection = (connection) => {
      connection.on("error", () => {});
      connection.pipe(connection);
    };
  }
}

export function startTestForwarder(
  dir: string,
  launcher: Launcher,
  overrides: Partial<ForwarderOptions> = {}
): Promise<Forwarder> {
  return Forwarder.start({
    channel: new UnixChannel(dir, "forwarder"),
    launcher,
    launch: testEnclaveLaunchConfig(),
    api: {host: "127.0.0.1", port: 0},
    metrics: {enabled: false, host: "127.0.0.1", port: 0},
    logger: testLogger,
    onSignerLog: () => {},
    ...overrides,
  });
}

/** A TCP server that echoes every byte. Stands in for KMS, a store, any outbound destination. */
export async function startEchoServer(): Promise<{port: number; close(): Promise<void>}> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.pipe(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** A UDP socket that sends every datagram back to its sender. Stands in for a time server. */
export async function startUdpEchoServer(): Promise<{
  port: number;
  /** Source port of each datagram received */
  senders: number[];
  close(): Promise<void>;
}> {
  const senders: number[] = [];
  const server = dgram.createSocket("udp4");
  server.on("message", (message, from) => {
    senders.push(from.port);
    server.send(message, from.port, from.address);
  });
  await new Promise<void>((resolve) => server.bind(0, "127.0.0.1", resolve));
  return {
    port: server.address().port,
    senders,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** Send `text` and resolve with the next datagram that comes back */
export function datagramRoundTrip(socket: DatagramSocket, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    socket.onMessage = (data) => resolve(Buffer.from(data).toString());
    socket.onClose = (error) => reject(error ?? new Error("closed before any reply"));
    socket.send(Buffer.from(text));
  });
}

export function connectTcp(port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({host: "127.0.0.1", port});
    socket.once("error", reject);
    socket.once("connect", () => resolve(socket));
  });
}

/** Write `text` and resolve with the first bytes that come back */
export function roundTrip(stream: Duplex, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    stream.once("data", (data: Buffer) => resolve(data.toString()));
    stream.once("error", reject);
    stream.once("close", () => reject(new Error("closed before any reply")));
    stream.write(text);
  });
}
