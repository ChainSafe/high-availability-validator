import assert from "node:assert/strict";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import {PublicKey, Signature, verify} from "@chainsafe/blst";

export type SignRequest = {type: string; signingRoot: string; [key: string]: unknown};
export type Fixture = {endpoint: string; pubkey: string; block: SignRequest; conflict: SignRequest};
export type Receipt = {pubkey: string; signingRoot: string; signature: string};
export type Response = {status: number | undefined; data: string};

export function runtimeDirectory(): string {
  const directory = process.env.SIM_RUNTIME;
  assert(directory && path.isAbsolute(directory), "Set SIM_RUNTIME to the absolute fixture directory");
  return directory;
}

export function readFixture(): Fixture {
  const fixture: Fixture = JSON.parse(fs.readFileSync(path.join(runtimeDirectory(), "smoke.json"), "utf8"));
  assert(new URL(fixture.endpoint).protocol === "https:");
  assert(/^0x[0-9a-f]{96}$/.test(fixture.pubkey));
  assert(fixture.block.type === "BLOCK_V2" && fixture.conflict.type === "BLOCK_V2");
  return fixture;
}

export function createClient(
  fixture: Fixture,
  concurrency = 1
): {
  request(
    route: string,
    options?: {body?: unknown; bearer?: string | null; ca?: string; servername?: string}
  ): Promise<Response>;
  close(): void;
} {
  const ca = fs.readFileSync(path.join(runtimeDirectory(), "server.crt"));
  const token = fs.readFileSync(path.join(runtimeDirectory(), "signing-token.txt"), "utf8").trim();
  const agent = new https.Agent({keepAlive: true, maxSockets: concurrency, maxCachedSessions: concurrency});
  return {
    close: () => agent.destroy(),
    request: (route, options = {}) =>
      new Promise((resolve, reject) => {
        const bearer = options.bearer === undefined ? token : options.bearer;
        const req = https.request(
          new URL(route, fixture.endpoint),
          {
            agent,
            ca: options.ca ?? ca,
            servername: options.servername,
            rejectUnauthorized: true,
            method: options.body === undefined ? "GET" : "POST",
            headers: {
              Accept: "application/json",
              ...(options.body === undefined ? {} : {"Content-Type": "application/json"}),
              ...(bearer ? {Authorization: `Bearer ${bearer}`} : {}),
            },
          },
          (res) => {
            let data = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => {
              data += chunk;
              if (data.length > 1024 * 1024) res.destroy(new Error("Oversized API response"));
            });
            res.on("error", reject);
            res.on("end", () => resolve({status: res.statusCode, data}));
          }
        );
        const deadline = setTimeout(() => req.destroy(new Error("API request exceeded 15 seconds")), 15000);
        req.on("close", () => clearTimeout(deadline));
        req.on("error", reject);
        req.end(options.body === undefined ? undefined : JSON.stringify(options.body));
      }),
  };
}

export function assertStatus(response: Response, status: number): void {
  assert.equal(response.status, status, `Expected HTTP ${status}`);
}

export function assertSignature(response: Response, fixture: Fixture): string {
  assertStatus(response, 200);
  const {signature} = JSON.parse(response.data) as {signature: string};
  assert(
    verify(
      Buffer.from(fixture.block.signingRoot.slice(2), "hex"),
      PublicKey.fromHex(fixture.pubkey),
      Signature.fromHex(signature)
    ),
    "Invalid BLS signature"
  );
  return signature;
}

export function readReceipt(): Receipt {
  const receipt: Receipt = JSON.parse(fs.readFileSync(path.join(runtimeDirectory(), "receipt.json"), "utf8"));
  const fixture = readFixture();
  assert.equal(receipt.pubkey, fixture.pubkey);
  assert.equal(receipt.signingRoot, fixture.block.signingRoot);
  return receipt;
}
