import {once} from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import bindings from "../src/bindings.js";
import {Server, adoptSocket} from "../src/sockets.js";

type NativeVsock = Record<"CONTROL_MESSAGE_SIZE", number> & {
  testing: {connectUnix(path: string): Promise<number>; listenUnix(path: string): number};
};
const native = (bindings as unknown as {vsock: NativeVsock}).vsock;

// Self-signed, test-only certificate for "localhost".
const cert = fs.readFileSync(path.join(import.meta.dirname, "fixtures/tls-cert.pem"));
const key = fs.readFileSync(path.join(import.meta.dirname, "fixtures/tls-key.pem"));

describe("tls over bridged sockets", () => {
  let dir: string;
  let server: Server;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "hav-"));
    server = new Server(native.testing.listenUnix(path.join(dir, "s")), native.CONTROL_MESSAGE_SIZE);
  });

  afterEach(async () => {
    await server.close();
    fs.rmSync(dir, {force: true, recursive: true});
  });

  it("terminates TLS on both ends with the bridge in between", async () => {
    const secureContext = tls.createSecureContext({cert, key});
    server.on("connection", (raw) => {
      const secure = new tls.TLSSocket(raw, {isServer: true, secureContext});
      secure.on("data", (chunk: Buffer) => secure.end(chunk.toString().toUpperCase()));
    });

    const raw = adoptSocket(await native.testing.connectUnix(path.join(dir, "s")));
    const client = tls.connect({ca: cert, servername: "localhost", socket: raw});
    await once(client, "secureConnect");
    expect(client.authorized).toBe(true);

    client.write("hello");
    const chunks: Buffer[] = [];
    for await (const chunk of client) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe("HELLO");
  });

  it("fails the handshake when the server name does not match the certificate", async () => {
    const secureContext = tls.createSecureContext({cert, key});
    server.on("connection", (raw) => {
      const secure = new tls.TLSSocket(raw, {isServer: true, secureContext});
      secure.on("error", () => secure.destroy());
    });

    const raw = adoptSocket(await native.testing.connectUnix(path.join(dir, "s")));
    const client = tls.connect({ca: cert, servername: "other.example", socket: raw});
    const [error] = (await once(client, "error")) as [NodeJS.ErrnoException];
    expect(error.code).toBe("ERR_TLS_CERT_ALTNAME_INVALID");
  });
});
