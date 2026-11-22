import net from "node:net";
import type {Duplex} from "node:stream";
import {Logger} from "@lodestar/utils";
import {Channel, ChannelServer, bridge} from "./channel.js";
import {Launched, Launcher} from "./launcher.js";
import {
  CONFIG_PORT,
  CONNECT_OK,
  EnclaveLaunchConfig,
  LOG_PORT,
  PROXY_PORT,
  encodeFrame,
  formatConnectError,
  parseConnect,
  readLine,
} from "./protocol.js";

/** The signer must accept on its API port this soon after launch, or the forwarder gives up (05) */
const DEFAULT_START_TIMEOUT_MS = 120_000;
const PROBE_INTERVAL_MS = 250;
/** A signer sends its `CONNECT` line at once */
const CONNECT_LINE_TIMEOUT_MS = 10_000;
const OUTBOUND_CONNECT_TIMEOUT_MS = 20_000;

export interface ForwarderOptions {
  /** The forwarder's end of the channel to the signer */
  channel: Channel;
  launcher: Launcher;
  /** Handed to the signer on `CONFIG_PORT` */
  launch: EnclaveLaunchConfig;
  /** Address clients connect to. The port maps 1:1 to the signer's port. */
  api: {host: string; port: number};
  metrics: {enabled: boolean; host: string; port: number};
  /** Outbound destinations the signer may reach, as `host:port` */
  allow: ReadonlySet<string>;
  logger: Logger;
  /** Receives the signer's log bytes. Default: this process's stdout. */
  onSignerLog?: (chunk: Buffer) => void;
  startTimeoutMs?: number;
}

/**
 * The untrusted helper outside the TEE (05 "Forwarder"): starts the signer, hands it the launch
 * config, and carries its bytes in both directions. It has no secrets, no signer logic, and
 * never looks inside what it forwards; TLS ends in the signer.
 */
export class Forwarder {
  private stopping: Promise<void> | null = null;

  private constructor(
    /** Bound API port */
    readonly apiPort: number,
    /** Bound metrics port, when metrics are enabled */
    readonly metricsPort: number | null,
    /** Resolves with the process exit code once the signer is gone and everything is closed */
    readonly exited: Promise<number>,
    private readonly launched: Launched,
    private readonly closeInbound: () => void
  ) {}

  /** Resolves once the signer accepts connections and the inbound listeners are open */
  static async start(opts: ForwarderOptions): Promise<Forwarder> {
    const {channel, launch, logger} = opts;
    const open = new Set<Duplex>();
    const track = (stream: Duplex): void => {
      open.add(stream);
      stream.once("close", () => open.delete(stream));
      // A reset on a forwarded stream is its peer's business, never a process-level error
      stream.on("error", () => {});
    };
    const servers: ChannelServer[] = [];
    const tcpServers: net.Server[] = [];
    const closeAll = async (): Promise<void> => {
      for (const server of tcpServers) server.close();
      await Promise.all(servers.map((server) => server.close()));
      for (const stream of open) stream.destroy();
    };

    let launched: Launched | undefined;
    try {
      const config = await channel.listen(CONFIG_PORT);
      servers.push(config);
      const frame = encodeFrame(launch);
      config.onConnection = (connection) => {
        track(connection);
        connection.end(frame);
      };

      const log = await channel.listen(LOG_PORT);
      servers.push(log);
      const onSignerLog = opts.onSignerLog ?? ((chunk: Buffer) => process.stdout.write(chunk));
      log.onConnection = (connection) => {
        track(connection);
        connection.on("data", onSignerLog);
      };

      const proxy = await channel.listen(PROXY_PORT);
      servers.push(proxy);
      proxy.onConnection = (connection) => {
        track(connection);
        void proxyOutbound(connection, opts.allow, track, logger);
      };

      launched = await opts.launcher.start();
      await waitUntilAccepting(channel, launch.api.port, launched, opts.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS);

      // Inbound listeners open only now: a client never reaches a signer that is not ready
      let metricsPort: number | null = null;
      if (opts.metrics.enabled) {
        const server = await listenInbound(channel, opts.metrics, launch.metrics.port, track);
        tcpServers.push(server);
        metricsPort = (server.address() as net.AddressInfo).port;
        logger.info("Forwarding metrics", {host: opts.metrics.host, port: metricsPort});
      }
      const api = await listenInbound(channel, opts.api, launch.api.port, track);
      tcpServers.push(api);
      const apiPort = (api.address() as net.AddressInfo).port;
      logger.info("Forwarder ready", {host: opts.api.host, port: apiPort, tee: launch.tee});

      const exited = launched.exited.then(async (code) => {
        if (code !== 0) logger.error("Signer stopped unexpectedly", {code});
        await closeAll();
        return code;
      });
      return new Forwarder(apiPort, metricsPort, exited, launched, () => {
        for (const server of tcpServers) server.close();
      });
    } catch (e) {
      // Stop the signer first: it must not outlive the only process that can reach it
      await launched?.stop().catch(() => {});
      await closeAll();
      throw e;
    }
  }

  /** Stop accepting clients, stop the signer, close everything. Idempotent. */
  stop(): Promise<void> {
    this.stopping ??= (async () => {
      this.closeInbound();
      await this.launched.stop();
      await this.exited;
    })();
    return this.stopping;
  }
}

/** Probe the signer's API port until it accepts. Rejects if the signer exits first or on timeout. */
async function waitUntilAccepting(
  channel: Channel,
  port: number,
  launched: Launched,
  timeoutMs: number
): Promise<void> {
  let exitCode: number | null = null;
  void launched.exited.then((code) => {
    exitCode = code;
  });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (exitCode !== null) throw new Error(`The signer exited with code ${exitCode} before it was ready`);
    try {
      const probe = await channel.connect(port);
      probe.on("error", () => {});
      probe.destroy();
      return;
    } catch {
      // Not listening yet
    }
    if (Date.now() >= deadline) throw new Error(`The signer did not accept connections within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS));
  }
}

/** TCP `address` → the signer's `signerPort`, one channel connection per client connection */
async function listenInbound(
  channel: Channel,
  address: {host: string; port: number},
  signerPort: number,
  track: (stream: Duplex) => void
): Promise<net.Server> {
  const server = net.createServer({allowHalfOpen: true}, (client) => {
    track(client);
    channel.connect(signerPort).then(
      (signer) => {
        track(signer);
        if (client.destroyed) signer.destroy();
        else bridge(client, signer);
      },
      () => client.destroy()
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(address.port, address.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  server.on("error", () => {});
  return server;
}

/** One `CONNECT <host> <port>` line, then raw bytes to and from that destination */
async function proxyOutbound(
  signer: Duplex,
  allow: ReadonlySet<string>,
  track: (stream: Duplex) => void,
  logger: Logger
): Promise<void> {
  let destination: string;
  let remote: net.Socket;
  try {
    const target = parseConnect(await readLine(signer, CONNECT_LINE_TIMEOUT_MS));
    destination = `${target.host}:${target.port}`;
    // Defence in depth only: the signer does not rely on this list (05)
    if (!allow.has(destination)) {
      logger.warn("Refused an outbound connection that is not on the allowlist", {destination});
      signer.end(formatConnectError("destination is not allowed"));
      return;
    }
    remote = await connectTcp(target.host, target.port);
  } catch (e) {
    if (!signer.destroyed) signer.end(formatConnectError((e as Error).message));
    return;
  }
  track(remote);
  if (signer.destroyed) {
    remote.destroy();
    return;
  }
  signer.write(`${CONNECT_OK}\n`);
  bridge(signer, remote);
}

function connectTcp(host: string, port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({host, port, allowHalfOpen: true});
    socket.setTimeout(OUTBOUND_CONNECT_TIMEOUT_MS, () => socket.destroy(new Error("connection timed out")));
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.off("error", reject);
      socket.setTimeout(0);
      resolve(socket);
    });
  });
}
