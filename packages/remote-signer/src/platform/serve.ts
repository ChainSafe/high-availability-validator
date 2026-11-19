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
export function serve(server: http.Server | https.Server, listener: Listener): Served {
  const open = new Set<Duplex>();
  let inFlight = 0;
  server.on("request", (_req: http.IncomingMessage, res: http.ServerResponse) => {
    inFlight++;
    res.once("close", () => inFlight--);
  });

  const accepting = (async () => {
    for await (const connection of listener.connections) {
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
