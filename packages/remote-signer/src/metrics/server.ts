import http from "node:http";
import {Registry} from "prom-client";
import {Logger} from "@lodestar/utils";

/** Prometheus endpoint, plain HTTP (06). Fed by `serve`; never listens itself. */
export function createMetricsServer(registry: Registry, logger: Logger): http.Server {
  return http.createServer((req, res) => {
    if (req.method !== "GET" || req.url !== "/metrics") {
      res.writeHead(404).end();
      return;
    }
    registry.metrics().then(
      (body) => res.writeHead(200, {"content-type": registry.contentType}).end(body),
      (e: Error) => {
        logger.error("Metrics collection failed", {}, e);
        res.writeHead(500).end();
      }
    );
  });
}
