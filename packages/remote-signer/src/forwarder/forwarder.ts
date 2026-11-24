import net from "node:net";
import type {Duplex} from "node:stream";
import {Logger} from "@lodestar/utils";
import {DatagramSocket} from "../platform/interface.js";
import {withTimeout} from "../util/timeout.js";
import {Channel, ChannelServer, bridge} from "./channel.js";
import {datagramsOverStream, dialUdp} from "./datagram.js";
import {Launched, Launcher} from "./launcher.js";
import {
  CONFIG_PORT,
  CONNECT_OK,
  EnclaveLaunchConfig,
  LOG_PORT,
  PROXY_PORT,
  ProxyRequest,
  STOP_REQUEST,
  allowKey,
  encodeFrame,
  formatConnectError,
  isAllowed,
  parseProxyRequest,
  readLine,
} from "./protocol.js";

/** The signer must accept on its API port this soon after launch, or the forwarder gives up (05) */
const DEFAULT_START_TIMEOUT_MS = 120_000;
const PROBE_INTERVAL_MS = 250;
/** A signer sends its `CONNECT` line at once */
const CONNECT_LINE_TIMEOUT_MS = 10_000;
const OUTBOUND_CONNECT_TIMEOUT_MS = 20_000;
/**
 * A signer asked to stop gets this long before it is ended from outside: it drains requests
 * for up to 5 s, then flushes history and releases its store (06 Lifecycle)
 */
const DEFAULT_STOP_GRACE_MS = 30_000;

export interface ForwarderOptions {
  /** The forwarder's end of the channel to the signer */
  channel: Channel;
  launcher: Launcher;
  /** Handed to the signer on `CONFIG_PORT` */
  launch: EnclaveLaunchConfig;
  /** Address clients connect to. The port maps 1:1 to the signer's port. */
  api: {host: string; port: number};
  metrics: {enabled: boolean; host: string; port: number};
  /**
   * Outbound destinations the signer may reach: `host:port` for TCP, `host:port/udp` for UDP; host
   * `*` is any. `null`: every destination. The signer decides where it connects; a list here is
   * the operator's own restriction (05).
   */
  allow: ReadonlySet<string> | null;
  logger: Logger;
  /** Aborting it during `start` ends the launch: the signer is stopped and `start` rejects */
  signal?: AbortSignal;
  /** Receives the signer's log bytes. Default: this process's stdout. */
  onSignerLog?: (chunk: Buffer) => void;
  startTimeoutMs?: number;
  stopGraceMs?: number;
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
    private readonly closeInbound: () => void,
    private readonly askSignerToStop: () => void,
    private readonly stopGraceMs: number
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
      const logConnections = new Set<Duplex>();
      log.onConnection = (connection) => {
        track(connection);
        logConnections.add(connection);
        connection.once("close", () => logConnections.delete(connection));
        connection.on("data", onSignerLog);
      };

      const proxy = await channel.listen(PROXY_PORT);
      servers.push(proxy);
      proxy.onConnection = (connection) => {
        track(connection);
        void proxyOutbound(connection, opts.allow, track, logger);
      };

      opts.signal?.throwIfAborted();
      launched = await opts.launcher.start();
      await waitUntilAccepting(
        channel,
        launch.api.port,
        launched,
        opts.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS,
        opts.signal
      );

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
      return new Forwarder(
        apiPort,
        metricsPort,
        exited,
        launched,
        () => {
          for (const server of tcpServers) server.close();
        },
        () => {
          for (const connection of logConnections) if (connection.writable) connection.write(STOP_REQUEST);
        },
        opts.stopGraceMs ?? DEFAULT_STOP_GRACE_MS
      );
    } catch (e) {
      // Stop the signer first: it must not outlive the only process that can reach it
      await launched?.stop().catch(() => {});
      await closeAll();
      throw e;
    }
  }

  /**
   * Stop accepting clients, ask the signer to stop and wait for it, end it if it does not,
   * close everything. Idempotent.
   */
  stop(): Promise<void> {
    this.stopping ??= (async () => {
      this.closeInbound();
      this.askSignerToStop();
      await this.launched.stop(this.stopGraceMs);
      await this.exited;
    })();
    return this.stopping;
  }
}

/** Probe the signer's API port until it accepts. Rejects if the signer exits first, on timeout or on abort. */
async function waitUntilAccepting(
  channel: Channel,
  port: number,
  launched: Launched,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<void> {
  let finished = false;
  let timer: NodeJS.Timeout | undefined;
  let onAbort = (): void => {};
  const probe = async (): Promise<void> => {
    while (!finished) {
      try {
        const stream = await channel.connect(port);
        stream.on("error", () => {});
        // Also dispose of a connection that arrives after timeout or signer exit.
        stream.destroy();
        return;
      } catch {
        // Not listening yet
      }
      if (!finished) await new Promise((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS));
    }
  };
  try {
    await Promise.race([
      probe(),
      launched.exited.then((code) => {
        throw new Error(`The signer exited with code ${code} before it was ready`);
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`The signer did not accept connections within ${timeoutMs} ms`)),
          timeoutMs
        );
      }),
      new Promise<never>((_, reject) => {
        onAbort = () => reject(signal?.reason as Error);
        if (signal?.aborted) onAbort();
        else signal?.addEventListener("abort", onAbort, {once: true});
      }),
    ]);
  } finally {
    finished = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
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

/**
 * One request line, then that destination's bytes: a TCP connection's stream for `CONNECT`,
 * framed datagrams for `UDP`
 */
async function proxyOutbound(
  signer: Duplex,
  allow: ReadonlySet<string> | null,
  track: (stream: Duplex) => void,
  logger: Logger
): Promise<void> {
  let request: ProxyRequest;
  let remote: net.Socket | DatagramSocket;
  try {
    request = parseProxyRequest(await readLine(signer, CONNECT_LINE_TIMEOUT_MS));
    // The operator's restriction, when there is one: the signer does not rely on it (05)
    if (allow !== null && !isAllowed(allow, request)) {
      logger.warn("Refused an outbound destination that is not on the allowlist", {destination: allowKey(request)});
      signer.end(formatConnectError("destination is not allowed"));
      return;
    }
    remote =
      request.kind === "tcp"
        ? await connectTcp(request.host, request.port)
        : await withTimeout(dialUdp(request.host, request.port), OUTBOUND_CONNECT_TIMEOUT_MS, (late) => late.close());
  } catch (e) {
    if (!signer.destroyed) signer.end(formatConnectError((e as Error).message));
    return;
  }
  if (remote instanceof net.Socket) track(remote);
  // The signer left while the destination was being reached. A TCP request may end its own
  // side and still wait for the reply; a UDP association with nobody sending is over.
  if (signer.destroyed || (!(remote instanceof net.Socket) && signer.readableEnded)) {
    if (remote instanceof net.Socket) remote.destroy();
    else remote.close();
    signer.destroy();
    return;
  }
  signer.write(`${CONNECT_OK}\n`);
  if (remote instanceof net.Socket) {
    bridge(signer, remote);
    return;
  }
  // The signer's stream is tracked: closing it, from either side or at shutdown, closes the socket
  const udp = remote;
  const local = datagramsOverStream(signer);
  local.onMessage = (data) => udp.send(data);
  local.onClose = () => udp.close();
  udp.onMessage = (data) => local.send(data);
  udp.onClose = () => local.close();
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
