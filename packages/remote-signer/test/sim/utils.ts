import assert from "node:assert/strict";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import {PublicKey, Signature, verify} from "@chainsafe/blst";
import {createBeaconConfig} from "@lodestar/config";
import {DOMAIN_BEACON_ATTESTER, DOMAIN_RANDAO} from "@lodestar/params";
import {ssz} from "@lodestar/types";
import {getNetworkGenesis, resolveNetwork} from "../../src/network.js";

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
  concurrency = 1,
  connection?: {hostname: string; port: number}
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
            ...connection,
            ca: options.ca ?? ca,
            servername: options.servername ?? (connection ? new URL(fixture.endpoint).hostname : undefined),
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

export function assertSignature(response: Response, fixture: Fixture, message = fixture.block): string {
  assertStatus(response, 200);
  const {signature} = JSON.parse(response.data) as {signature: string};
  assert(
    verify(
      Buffer.from(message.signingRoot.slice(2), "hex"),
      PublicKey.fromHex(fixture.pubkey),
      Signature.fromHex(signature)
    ),
    "Invalid BLS signature"
  );
  return signature;
}

/** Stable duties derived from the fixture's saved slot, so restarts cannot choose a fresh epoch. */
export function additionalDuties(fixture: Fixture): {
  attestation: SignRequest;
  doubleVote: SignRequest;
  surround: SignRequest;
  randao: SignRequest;
} {
  const block = fixture.block.beacon_block as {block_header: {slot: string}};
  const epoch = Math.floor(Number(block.block_header.slot) / 32);
  assert(Number.isSafeInteger(epoch) && epoch >= 3);
  const network = {chainConfig: "hoodi", ...getNetworkGenesis("hoodi")};
  const resolved = resolveNetwork(network);
  const config = createBeaconConfig(resolved.chainConfig, resolved.genesisValidatorsRoot);
  const hex = (bytes: Uint8Array): string => `0x${Buffer.from(bytes).toString("hex")}`;
  const forkInfo = (slot: number): unknown => {
    const fork = config.getForkInfo(slot);
    return {
      fork: {
        previous_version: hex(fork.prevVersion),
        current_version: hex(fork.version),
        epoch: String(Math.floor(slot / 32)),
      },
      genesis_validators_root: network.genesisValidatorsRoot,
    };
  };
  const attestation = (source: number, target: number, byte: number): SignRequest => {
    const slot = target * 32;
    const data = {
      slot,
      index: 0,
      beaconBlockRoot: new Uint8Array(32).fill(byte),
      source: {epoch: source, root: new Uint8Array(32)},
      target: {epoch: target, root: new Uint8Array(32)},
    };
    return {
      type: "ATTESTATION",
      fork_info: forkInfo(slot),
      attestation: ssz.phase0.AttestationData.toJson(data),
      signingRoot: hex(
        ssz.phase0.SigningData.hashTreeRoot({
          objectRoot: ssz.phase0.AttestationData.hashTreeRoot(data),
          domain: config.getDomain(slot, DOMAIN_BEACON_ATTESTER),
        })
      ),
    };
  };
  return {
    attestation: attestation(epoch - 2, epoch - 1, 1),
    doubleVote: attestation(epoch - 2, epoch - 1, 2),
    surround: attestation(epoch - 3, epoch, 3),
    randao: {
      type: "RANDAO_REVEAL",
      fork_info: forkInfo(epoch * 32),
      randao_reveal: {epoch: String(epoch)},
      signingRoot: hex(
        ssz.phase0.SigningData.hashTreeRoot({
          objectRoot: ssz.Epoch.hashTreeRoot(epoch),
          domain: config.getDomain(epoch * 32, DOMAIN_RANDAO),
        })
      ),
    },
  };
}

export async function assertRetainedHistory(client: ReturnType<typeof createClient>, fixture: Fixture): Promise<void> {
  const receipt = readReceipt();
  const duties = additionalDuties(fixture);
  const attestationReceipt: Receipt = JSON.parse(
    fs.readFileSync(path.join(runtimeDirectory(), "attestation-receipt.json"), "utf8")
  );
  assert.equal(attestationReceipt.pubkey, fixture.pubkey);
  assert.equal(attestationReceipt.signingRoot, duties.attestation.signingRoot);
  const route = `/api/v1/eth2/sign/${fixture.pubkey}`;
  // Both conflicting duties precede retries: replay must not conceal a lost record of either kind.
  assertStatus(await client.request(route, {body: fixture.conflict}), 412);
  assertStatus(await client.request(route, {body: duties.doubleVote}), 412);
  assertStatus(await client.request(route, {body: duties.surround}), 412);
  assert.equal(assertSignature(await client.request(route, {body: fixture.block}), fixture), receipt.signature);
  assert.equal(
    assertSignature(await client.request(route, {body: duties.attestation}), fixture, duties.attestation),
    attestationReceipt.signature
  );
}

export function readReceipt(): Receipt {
  const receipt: Receipt = JSON.parse(fs.readFileSync(path.join(runtimeDirectory(), "receipt.json"), "utf8"));
  const fixture = readFixture();
  assert.equal(receipt.pubkey, fixture.pubkey);
  assert.equal(receipt.signingRoot, fixture.block.signingRoot);
  return receipt;
}
