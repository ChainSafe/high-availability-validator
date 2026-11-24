import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import {TeePlatform} from "./interface.js";

// Turns a platform into what a cloud client library accepts (network research, "Recommended
// design"). The platform only carries bytes: TLS ends in this process and the server is checked
// against the name the client asked for, so the forwarder cannot stand in for it.

export interface HttpsAgentOptions {
  /** PEM root certificates for this agent's destinations. Default: the roots built into Node.js. */
  ca?: string | string[];
}

/**
 * An HTTPS agent whose connections are opened with `platform.dial`. For clients that take an
 * agent, such as the AWS SDK: `new NodeHttpHandler({httpsAgent: createHttpsAgent(platform)})`.
 * Connections are kept open and reused between requests.
 */
export function createHttpsAgent(platform: Pick<TeePlatform, "dial">, opts: HttpsAgentOptions = {}): https.Agent {
  const agent = new https.Agent({keepAlive: true});
  // Node calls this for each new connection. Returning nothing and answering through the
  // callback is the asynchronous form: the dial has to finish before TLS can start.
  agent.createConnection = (options, callback) => {
    const host = options.host ?? options.hostname ?? "";
    const port = Number(options.port ?? 443);
    platform.dial(host, port).then(
      (stream) => {
        const socket = tls.connect({
          socket: stream,
          // The name the certificate must carry
          host,
          // The server name extension carries DNS names only (RFC 6066)
          servername: net.isIP(host) === 0 ? host : undefined,
          ca: opts.ca,
          // Said outright: left out, Node.js takes the default from the environment variable
          // NODE_TLS_REJECT_UNAUTHORIZED, and "0" there would accept any certificate
          rejectUnauthorized: true,
        });
        // A failed handshake reaches the request as this socket's error
        callback?.(null, socket);
      },
      (error: Error) => callback?.(error, undefined as never)
    );
    return undefined;
  };
  return agent;
}

/**
 * A plain HTTP agent whose connections are opened with `platform.dial`. Nothing is encrypted and
 * nobody proves who answers: only for a destination on a host the operator trusts, such as a
 * store emulator on the signer's own machine. Never used in a TEE.
 */
export function createHttpAgent(platform: Pick<TeePlatform, "dial">): http.Agent {
  const agent = new http.Agent({keepAlive: true});
  // The asynchronous form, as in `createHttpsAgent`
  agent.createConnection = (options, callback) => {
    const host = options.host ?? options.hostname ?? "";
    const port = Number(options.port ?? 80);
    platform.dial(host, port).then(
      (stream) => callback?.(null, stream),
      (error: Error) => callback?.(error, undefined as never)
    );
    return undefined;
  };
  return agent;
}
