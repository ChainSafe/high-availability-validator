import https from "node:https";
import {describe, expect, it} from "vitest";
import {NonePlatform} from "../../../src/platform/none.js";
import {createHttpsAgent} from "../../../src/platform/transport.js";

// The tests that reach an HTTPS or HTTP server through the agents are in
// test/e2e-mainnet/platform/transport.test.ts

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
  /** Nothing listens there, and nothing is asked to: the dial is all the agent has */
  const port = 8443;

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
