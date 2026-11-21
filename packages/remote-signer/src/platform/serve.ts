import type http from "node:http";
import type https from "node:https";
import type {Duplex} from "node:stream";
import {Listener} from "./interface.js";

export interface Served {
  /** Stop accepting, wait up to `drainMs` for requests in flight, then destroy what is left */
  close(drainMs: number): Promise<void>;
}

/**
 * Feed a platform listener's connections into an HTTP(S) server that never listens itself.
 * An `https.Server` wraps each raw stream in TLS on "connection", so TLS ends in the signer.
 */
/**
 * More open connections than this are refused: a bound on sockets and on buffered request bodies.
 * Kept under the usual 1024 file-descriptor limit less what the file store needs. There is no
 * per-client share: on a TEE platform the streams carry no client address.
 */
export const MAX_CONNECTIONS = 768;

export function serve(server: http.Server | https.Server, listener: Listener): Served {
  const open = new Set<Duplex>();
  let inFlight = 0;
  // Node enforces `headersTimeout` and `requestTimeout` from a periodic check that it starts on
  // the "listening" event. This server never listens, so without this line a client that
  // connects and sends nothing, or half a request, would hold its socket forever.
  server.emit("listening");
  // A malformed request: Node answers 400 by default, but only if the socket is still writable
  server.on("clientError", (_err: Error, socket: Duplex) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    else socket.destroy();
  });
  server.on("request", (_req: http.IncomingMessage, res: http.ServerResponse) => {
    inFlight++;
    res.once("close", () => inFlight--);
  });

  const accepting = (async () => {
    for await (const connection of listener.connections) {
      if (open.size >= MAX_CONNECTIONS) {
        connection.destroy();
        continue;
      }
      open.add(connection);
      connection.once("close", () => open.delete(connection));
      // A reset on the raw stream is the peer's business, never a process-level error
      connection.on("error", () => {});
      server.emit("connection", connection);
    }
  })();

  return {
    async close(drainMs: number): Promise<void> {
      await listener.close();
      await accepting;
      // The server never listened, so it does not track its connections and
      // `closeIdleConnections()` does nothing: wait for the messages in flight, then
      // destroy every stream. Idle keep-alive connections are among them.
      const deadline = Date.now() + drainMs;
      while (inFlight > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      for (const connection of open) connection.destroy();
    },
  };
}

/** `dial` target of the loopback check (06 TLS and Authentication tables) */
export function isLoopback(host: string): boolean {
  return host === "localhost" || host === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}
