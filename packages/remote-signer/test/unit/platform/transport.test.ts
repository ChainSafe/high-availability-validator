import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import {afterAll, beforeAll, describe, expect, it, vi} from "vitest";
import {NonePlatform} from "../../../src/platform/none.js";
import {createHttpAgent, createHttpsAgent} from "../../../src/platform/transport.js";
import {makeTlsFixture} from "../../utils/node.js";

/** One GET through `agent`; resolves with the status and body, or rejects with the request's error */
function get(agent: https.Agent, host: string, port: number): Promise<{status: number; body: string}> {
  return new Promise((resolve, reject) => {
    const req = https.request({agent, host, port, path: "/", method: "GET"}, (res) => {
      let body = "";
      res.on("data", (chunk: Buffer) => (body += chunk.toString()));
      res.on("end", () => resolve({status: res.statusCode ?? 0, body}));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("createHttpsAgent", () => {
  let fixture: ReturnType<typeof makeTlsFixture>;
  let server: https.Server;
  let port: number;
  let connections = 0;

  beforeAll(async () => {
    // A certificate for 127.0.0.1 and localhost, signed by itself
    fixture = makeTlsFixture();
    server = https.createServer({cert: fixture.cert, key: fixture.key}, (_req, res) => res.end("hello"));
    server.on("connection", () => connections++);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as net.AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(fixture.dir, {recursive: true, force: true});
  });

  it("opens every connection with the platform's dial and verifies the server", async () => {
    const platform = new NonePlatform();
    const dialed: string[] = [];
    const dial = platform.dial.bind(platform);
    platform.dial = (host, dialPort) => {
      dialed.push(`${host}:${dialPort}`);
      return dial(host, dialPort);
    };
    const agent = createHttpsAgent(platform, {ca: fixture.cert});
    try {
      expect(await get(agent, "127.0.0.1", port)).toEqual({status: 200, body: "hello"});
      expect(dialed).toEqual([`127.0.0.1:${port}`]);
      // The connection is kept and used again
      const before = connections;
      expect(await get(agent, "127.0.0.1", port)).toEqual({status: 200, body: "hello"});
      expect(connections).toBe(before);
      expect(dialed).toHaveLength(1);
    } finally {
      agent.destroy();
    }
  });

  it("refuses a server whose certificate is not from the given roots", async () => {
    const other = makeTlsFixture();
    const agent = createHttpsAgent(new NonePlatform(), {ca: other.cert});
    try {
      await expect(get(agent, "127.0.0.1", port)).rejects.toThrow();
    } finally {
      agent.destroy();
      fs.rmSync(other.dir, {recursive: true, force: true});
    }
  });

  it("verifies the server even when the environment tells Node.js not to", async () => {
    // Node.js reads this variable at every connection that does not say what it wants
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    const other = makeTlsFixture();
    const agent = createHttpsAgent(new NonePlatform(), {ca: other.cert});
    try {
      await expect(get(agent, "127.0.0.1", port)).rejects.toThrow(/self-signed certificate|unable to verify/);
    } finally {
      vi.unstubAllEnvs();
      agent.destroy();
      fs.rmSync(other.dir, {recursive: true, force: true});
    }
  });

  it("refuses a server that the platform connected to in place of the one asked for", async () => {
    // The untrusted side answers for another name: the certificate does not carry it
    const platform = new NonePlatform();
    const dial = platform.dial.bind(platform);
    platform.dial = () => dial("127.0.0.1", port);
    const agent = createHttpsAgent(platform, {ca: fixture.cert});
    try {
      await expect(get(agent, "kms.us-east-1.amazonaws.com", 443)).rejects.toThrow(/altnames|does not match/);
    } finally {
      agent.destroy();
    }
  });

  it("fails the request when the dial fails", async () => {
    const platform = new NonePlatform();
    platform.dial = async () => {
      throw new Error("Forwarder refused the destination");
    };
    const agent = createHttpsAgent(platform);
    try {
      await expect(get(agent, "127.0.0.1", port)).rejects.toThrow("Forwarder refused the destination");
    } finally {
      agent.destroy();
    }
  });
});

describe("createHttpAgent", () => {
  it("opens every connection with the platform's dial and reuses it", async () => {
    let connections = 0;
    const server = http.createServer((_req, res) => res.end("plain"));
    server.on("connection", () => connections++);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as net.AddressInfo).port;

    const platform = new NonePlatform();
    const dialed: string[] = [];
    const dial = platform.dial.bind(platform);
    platform.dial = (host, dialPort) => {
      dialed.push(`${host}:${dialPort}`);
      return dial(host, dialPort);
    };
    const agent = createHttpAgent(platform);
    const get = (): Promise<string> =>
      new Promise((resolve, reject) => {
        const req = http.request({agent, host: "127.0.0.1", port, path: "/"}, (res) => {
          let body = "";
          res.on("data", (chunk: Buffer) => (body += chunk.toString()));
          res.on("end", () => resolve(body));
        });
        req.on("error", reject);
        req.end();
      });
    try {
      expect(await get()).toBe("plain");
      expect(await get()).toBe("plain");
      expect(dialed).toEqual([`127.0.0.1:${port}`]);
      expect(connections).toBe(1);

      platform.dial = async () => {
        throw new Error("Forwarder refused the destination");
      };
      const fresh = createHttpAgent(platform);
      await expect(
        new Promise((resolve, reject) => {
          const req = http.request({agent: fresh, host: "127.0.0.1", port, path: "/"}, resolve);
          req.on("error", reject);
          req.end();
        })
      ).rejects.toThrow("Forwarder refused the destination");
      fresh.destroy();
    } finally {
      agent.destroy();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
