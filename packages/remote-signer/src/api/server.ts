import http from "node:http";
import https from "node:https";
import {FastifyInstance, FastifyRequest, fastify} from "fastify";
import {BeaconConfig} from "@lodestar/config";
import {AttestedStatus, PubkeyHex, Signer, isSignerError} from "@lodestar/signer";
import {Logger, toHex} from "@lodestar/utils";
import {TlsPayload} from "../bundle/types.js";
import {Metrics} from "../metrics/metrics.js";
import {Authenticator, Role} from "./auth.js";
import {ApiError, STATUS_BY_SIGNER_ERROR} from "./errors.js";
import {parseSignMessage} from "./signMessage.js";

// Web3Signer-compatible API (06). The server never listens: `serve` feeds it connections
// from the platform listener, so the same code runs inside a TEE.

const BODY_LIMIT_BYTES = 1024 * 1024;

/** The `http.ServerOptions` that bound how long a client may take, all required, in milliseconds */
export type HttpTimeouts = Readonly<
  Required<
    Pick<http.ServerOptions, "headersTimeout" | "requestTimeout" | "keepAliveTimeout" | "connectionsCheckingInterval">
  >
>;

/**
 * Limits on how long a client may take. A sign message is small and a validator client sends it
 * at once; anything slower is broken or hostile. Enforced by Node's connection tracking, which
 * `serve` starts (it does not start by itself on a server that never listens).
 */
export const HTTP_TIMEOUTS: HttpTimeouts = {
  /** Connect to complete request headers */
  headersTimeout: 2_000,
  /** Connect to complete request, body included */
  requestTimeout: 5_000,
  /**
   * Idle time between requests on one connection. Deliberately longer than a slot (12 s): a
   * validator client signs every slot, and a shorter value would make it reconnect, and redo
   * the TLS handshake, for each one. An idle connection costs a socket, bounded by the cap.
   */
  keepAliveTimeout: 30_000,
  /** How often the limits above are checked */
  connectionsCheckingInterval: 1_000,
};
/** Connect to completed TLS handshake */
const TLS_HANDSHAKE_TIMEOUT_MS = 5_000;
const MAX_ATTESTED_PUBKEYS = 4096;
/** Accepts both 48-byte BLS / zero-prefixed beacon IDs and 40-byte leanXMSS pubkeys. */
const PUBKEY_HEX = /^0x([0-9a-fA-F]{96}|[0-9a-fA-F]{80})$/;
const UINT_DECIMAL = /^(0|[1-9][0-9]{0,14})$/;
const ATTESTED_NAMES: Record<AttestedStatus, string> = {
  [AttestedStatus.no]: "no",
  [AttestedStatus.yes]: "yes",
  [AttestedStatus.unknown]: "unknown",
};

export interface ApiServerOptions {
  signer: Signer;
  /** Of the signer's network; picks SSZ types by fork */
  config: BeaconConfig;
  auth: Authenticator;
  /** Absent → plain HTTP */
  tls?: TlsPayload;
  logger: Logger;
  metrics?: Metrics;
}

export interface ApiServer {
  app: FastifyInstance;
  /** Hand to `serve` */
  server: http.Server | https.Server;
}

export async function createApiServer(opts: ApiServerOptions): Promise<ApiServer> {
  const {signer, config, auth, logger, metrics} = opts;
  let server: http.Server | https.Server | undefined;

  const app = fastify({
    bodyLimit: BODY_LIMIT_BYTES,
    serverFactory: (handler) => {
      server =
        opts.tls === undefined
          ? http.createServer(HTTP_TIMEOUTS, handler)
          : https.createServer(
              {
                ...HTTP_TIMEOUTS,
                cert: opts.tls.cert,
                key: opts.tls.key,
                minVersion: "TLSv1.2",
                handshakeTimeout: TLS_HANDSHAKE_TIMEOUT_MS,
              },
              handler
            );
      return server;
    },
  });

  // Routes that need a token. `role` is checked here when it does not depend on the message.
  const PROTECTED: Record<string, {role?: Role}> = {
    "/api/v1/eth2/sign/:identifier": {},
    "/api/v1/eth2/publicKeys": {role: Role.signing},
    "/chainsafe/v1/attested": {role: Role.signing},
  };
  const rolesOf = new WeakMap<FastifyRequest, Set<Role>>();

  // Authentication runs on the request line and headers, before a single byte of the body is
  // read or parsed: an unauthenticated client cannot make the signer buffer its message.
  app.addHook("onRequest", async (req) => {
    const route = PROTECTED[req.routeOptions.url ?? ""];
    if (route === undefined) return;
    const roles = auth.roles(req.headers.authorization);
    if (roles.size === 0) {
      logger.verbose("Rejected message without a valid bearer token", {url: req.url.slice(0, 128)});
      throw new ApiError(401, "Missing or invalid bearer token");
    }
    if (route.role !== undefined && !roles.has(route.role)) {
      logger.warn("Rejected message: token has the wrong role", {url: req.url.slice(0, 128), required: route.role});
      throw new ApiError(403, `Message requires the ${route.role} role`);
    }
    rolesOf.set(req, roles);
  });

  // Every answered request, whatever the route or outcome. Unknown paths share one label value.
  app.addHook("onResponse", async (req, reply) => {
    metrics?.apiRequestsTotal.inc({route: req.routeOptions.url ?? "unknown", status: String(reply.statusCode)});
  });

  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof ApiError) {
      if (err.status === 401) void reply.header("www-authenticate", "Bearer");
      return reply.status(err.status).send({message: err.message});
    }
    if (isSignerError(err)) {
      const status = STATUS_BY_SIGNER_ERROR[err.code];
      if (status >= 500) {
        logger.error("Message failed", {url: req.url, code: err.code}, err);
        // Store and internal failure details stay in the log
        return reply.status(status).send({code: err.code, message: err.code});
      }
      return reply.status(status).send({code: err.code, message: err.message});
    }
    // fastify's own errors: malformed JSON, body too large, unsupported media type
    const status = (err as {statusCode?: number}).statusCode;
    if (status !== undefined && status >= 400 && status < 500) {
      return reply.status(status).send({message: (err as Error).message});
    }
    logger.error("Message failed", {url: req.url}, err as Error);
    return reply.status(500).send({message: "INTERNAL"});
  });

  app.post("/api/v1/eth2/sign/:identifier", async (req, reply) => {
    // Authenticated in `onRequest`; which role the message needs is known only once it is parsed
    const roles = rolesOf.get(req) ?? new Set<Role>();

    let type = "unknown";
    let pubkey: PubkeyHex | undefined;
    const end = metrics?.signDurationSeconds.startTimer();
    try {
      pubkey = parsePubkey((req.params as {identifier: string}).identifier);
      const message = parseSignMessage(config, req.body, (slot) => signer.isPqSlot(slot));
      type = message.type;
      if (!roles.has(message.role))
        throw new ApiError(403, `Message of type ${type} requires the ${message.role} role`);

      const signature = toHex(await message.sign(signer, pubkey));
      metrics?.signRequestsTotal.inc({type, result: "ok"});
      logger.debug("Signed message", {type, pubkey});
      return wantsJson(req) ? reply.send({signature}) : reply.type("text/plain").send(signature);
    } catch (e) {
      const result = isSignerError(e) ? e.code : e instanceof ApiError ? String(e.status) : "error";
      metrics?.signRequestsTotal.inc({type, result});
      // Every refusal is a duty the validator misses: visible at the default log level, with the
      // reason. The message body is never logged. Store and internal failures are logged with
      // their cause by the error handler.
      const status = isSignerError(e) ? STATUS_BY_SIGNER_ERROR[e.code] : e instanceof ApiError ? e.status : 500;
      if (status < 500) {
        logger.warn("Refused message", {type, pubkey: pubkey ?? "invalid", result, reason: (e as Error).message});
      }
      throw e;
    } finally {
      end?.({type});
    }
  });

  app.get("/api/v1/eth2/publicKeys", async () => {
    return signer.publicKeys().map((key) => key.pubkey);
  });

  app.post("/chainsafe/v1/attested", async (req) => {
    const {epoch, pubkeys} = parseAttestedQuery(req.body);
    const statuses = await signer.attested(epoch, pubkeys);
    return {data: pubkeys.map((pubkey, i) => ({pubkey, attested: ATTESTED_NAMES[statuses[i]]}))};
  });

  // No token: load balancers and supervisors probe these (06)
  app.get("/upcheck", async (req, reply) => {
    if (!signer.status().ready) return reply.status(503).send({status: "UNAVAILABLE"});
    // Web3Signer answers plain `OK`; lodestar's client asks for and requires JSON
    return wantsJson(req) ? reply.send({status: "OK"}) : reply.type("text/plain").send("OK");
  });

  app.get("/healthcheck", async (_req, reply) => {
    const status = signer.status();
    return reply.status(status.ready ? 200 : 503).send(status);
  });

  await app.ready();
  if (server === undefined) throw new Error("fastify did not create a server");
  return {app, server};
}

function wantsJson(req: FastifyRequest): boolean {
  return (req.headers.accept ?? "").includes("application/json");
}

function parsePubkey(identifier: string): PubkeyHex {
  if (!PUBKEY_HEX.test(identifier)) {
    throw new ApiError(400, "Identifier must be a 0x-prefixed 48-byte or 40-byte public key");
  }
  return identifier.toLowerCase();
}

function parseAttestedQuery(body: unknown): {epoch: number; pubkeys: PubkeyHex[]} {
  if (typeof body !== "object" || body === null) throw new ApiError(400, "Attested query must be a JSON object");
  const {epoch, pubkeys} = body as {epoch?: unknown; pubkeys?: unknown};
  if (typeof epoch !== "string" || !UINT_DECIMAL.test(epoch)) {
    throw new ApiError(400, "Attested query epoch must be a decimal string");
  }
  if (!Array.isArray(pubkeys) || pubkeys.length > MAX_ATTESTED_PUBKEYS) {
    throw new ApiError(400, `Attested query pubkeys must be an array of at most ${MAX_ATTESTED_PUBKEYS}`);
  }
  return {epoch: Number(epoch), pubkeys: pubkeys.map((p) => parsePubkey(typeof p === "string" ? p : ""))};
}
