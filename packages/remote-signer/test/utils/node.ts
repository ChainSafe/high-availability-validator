import {execFileSync} from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import {PublicKey, SecretKey, Signature, verify} from "@chainsafe/blst";
import {BeaconConfig, createBeaconConfig, createChainConfig} from "@lodestar/config";
import {LogLevel} from "@lodestar/logger";
import {DOMAIN_BEACON_ATTESTER, DOMAIN_BEACON_PROPOSER, DOMAIN_RANDAO} from "@lodestar/params";
import {phase0, ssz} from "@lodestar/types";
import {fetch, fromHex, toHex, toPubkeyHex} from "@lodestar/utils";
import {SignerConfig} from "../../src/bundle/types.js";
import {createLogger} from "../../src/logger.js";
import {LaunchConfig} from "../../src/node/signerNode.js";

/** Every fork through heze active from genesis, as an inline chain config (04 payload form) */
export const CHAIN_CONFIG_JSON = {
  ALTAIR_FORK_EPOCH: "0",
  BELLATRIX_FORK_EPOCH: "0",
  CAPELLA_FORK_EPOCH: "0",
  DENEB_FORK_EPOCH: "0",
  ELECTRA_FORK_EPOCH: "0",
  FULU_FORK_EPOCH: "0",
  GLOAS_FORK_EPOCH: "0",
  HEZE_FORK_EPOCH: "0",
};
const chainConfig = createChainConfig({
  ALTAIR_FORK_EPOCH: 0,
  BELLATRIX_FORK_EPOCH: 0,
  CAPELLA_FORK_EPOCH: 0,
  DENEB_FORK_EPOCH: 0,
  ELECTRA_FORK_EPOCH: 0,
  FULU_FORK_EPOCH: 0,
  GLOAS_FORK_EPOCH: 0,
  HEZE_FORK_EPOCH: 0,
});

export const GVR_HEX = `0x${"42".repeat(32)}`;
export const SLOTS_PER_EPOCH = 32;
/** The signer runs on the real clock: genesis is placed so that "now" is the middle of this slot */
export const CURRENT_SLOT = 100 * SLOTS_PER_EPOCH + 5;
export const CURRENT_EPOCH = 100;
export const GENESIS_TIME =
  Math.floor(Date.now() / 1000) - Math.floor((CURRENT_SLOT * chainConfig.SLOT_DURATION_MS) / 1000) - 3;

export const config: BeaconConfig = createBeaconConfig(chainConfig, fromHex(GVR_HEX));

export const secretKeys = [1, 2].map((n) => SecretKey.fromKeygen(new Uint8Array(32).fill(n)));
export const pubkeys = secretKeys.map((sk) => toPubkeyHex(sk.toPublicKey().toBytes()));

export function testSignerConfig(overrides: Partial<SignerConfig> = {}): SignerConfig {
  return {
    network: {genesisValidatorsRoot: GVR_HEX, genesisTime: GENESIS_TIME, chainConfig: CHAIN_CONFIG_JSON},
    store: {type: "memory"},
    api: {},
    keys: secretKeys.map((sk) => ({scheme: "bls12381", secretKey: toHex(sk.toBytes())})),
    ...overrides,
  };
}

export function testLaunchConfig(overrides: Partial<LaunchConfig> = {}): LaunchConfig {
  return {
    tee: "none",
    // Port 0: the OS picks a free one
    api: {host: "127.0.0.1", port: 0},
    metrics: {enabled: false, host: "127.0.0.1", port: 0},
    history: {enabled: true, retentionDays: 0},
    dangerouslyInsecure: false,
    ...overrides,
  };
}

export const testLogger = createLogger({level: LogLevel.error});

export function forkInfoJson(slot: number): Record<string, unknown> {
  const fork = config.getForkInfo(slot);
  return {
    fork: {
      previous_version: toHex(fork.prevVersion),
      current_version: toHex(fork.version),
      epoch: String(Math.floor(slot / SLOTS_PER_EPOCH)),
    },
    genesis_validators_root: GVR_HEX,
  };
}

function signingRoot(type: {hashTreeRoot(v: never): Uint8Array}, value: unknown, domain: Uint8Array): Uint8Array {
  return ssz.phase0.SigningData.hashTreeRoot({objectRoot: type.hashTreeRoot(value as never), domain});
}

export interface TestMessage {
  body: Record<string, unknown>;
  signingRoot: Uint8Array;
}

export function attestationMessage(sourceEpoch: number, targetEpoch: number, blockRoot = 0xaa): TestMessage {
  const data: phase0.AttestationData = {
    slot: targetEpoch * SLOTS_PER_EPOCH,
    index: 0,
    beaconBlockRoot: new Uint8Array(32).fill(blockRoot),
    source: {epoch: sourceEpoch, root: new Uint8Array(32).fill(1)},
    target: {epoch: targetEpoch, root: new Uint8Array(32).fill(2)},
  };
  const slot = targetEpoch * SLOTS_PER_EPOCH;
  const root = signingRoot(ssz.phase0.AttestationData, data, config.getDomain(slot, DOMAIN_BEACON_ATTESTER));
  return {
    body: {
      type: "ATTESTATION",
      fork_info: forkInfoJson(slot),
      signingRoot: toHex(root),
      attestation: ssz.phase0.AttestationData.toJson(data),
    },
    signingRoot: root,
  };
}

export function blockMessage(slot: number, bodyRoot = 0xbb): TestMessage {
  const header: phase0.BeaconBlockHeader = {
    slot,
    proposerIndex: 7,
    parentRoot: new Uint8Array(32).fill(3),
    stateRoot: new Uint8Array(32).fill(4),
    bodyRoot: new Uint8Array(32).fill(bodyRoot),
  };
  const root = signingRoot(ssz.phase0.BeaconBlockHeader, header, config.getDomain(slot, DOMAIN_BEACON_PROPOSER));
  return {
    body: {
      type: "BLOCK_V2",
      fork_info: forkInfoJson(slot),
      signingRoot: toHex(root),
      beacon_block: {
        version: config.getForkName(slot).toUpperCase(),
        block_header: ssz.phase0.BeaconBlockHeader.toJson(header),
      },
    },
    signingRoot: root,
  };
}

export function randaoMessage(epoch: number): TestMessage {
  const slot = epoch * SLOTS_PER_EPOCH;
  const root = signingRoot(ssz.Epoch, epoch, config.getDomain(slot, DOMAIN_RANDAO));
  return {
    body: {
      type: "RANDAO_REVEAL",
      fork_info: forkInfoJson(slot),
      signingRoot: toHex(root),
      randao_reveal: {epoch: String(epoch)},
    },
    signingRoot: root,
  };
}

export function exitMessage(epoch: number): TestMessage {
  const exit: phase0.VoluntaryExit = {epoch, validatorIndex: 9};
  const slot = epoch * SLOTS_PER_EPOCH;
  const domain = config.getDomainForVoluntaryExit(slot);
  const root = signingRoot(ssz.phase0.VoluntaryExit, exit, domain);
  // As lodestar: exits use the Capella fork after Deneb (EIP-7044)
  const capella = config.forks.capella;
  return {
    body: {
      type: "VOLUNTARY_EXIT",
      fork_info: {
        fork: {
          previous_version: toHex(capella.prevVersion),
          current_version: toHex(capella.version),
          epoch: String(epoch),
        },
        genesis_validators_root: GVR_HEX,
      },
      signingRoot: toHex(root),
      voluntary_exit: ssz.phase0.VoluntaryExit.toJson(exit),
    },
    signingRoot: root,
  };
}

export function verifySignature(pubkeyHex: string, message: TestMessage, signatureHex: string): boolean {
  return verify(message.signingRoot, PublicKey.fromHex(pubkeyHex), Signature.fromHex(signatureHex));
}

export interface TestResponse {
  status: number;
  contentType: string;
  text: string;
  json: any;
}

/** Minimal client for http and https with a custom CA; `fetch` cannot take one */
export function request(
  url: string,
  opts: {method?: string; body?: unknown; rawBody?: string; headers?: Record<string, string>; ca?: string} = {}
): Promise<TestResponse> {
  const body = opts.rawBody ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
  const headers: Record<string, string> = {accept: "application/json", ...opts.headers};
  if (body !== undefined) headers["content-type"] ??= "application/json";
  const target = new URL(url);
  if (target.protocol === "https:") {
    return new Promise((resolve, reject) => {
      const req = https.request(
        target,
        {method: opts.method ?? (body ? "POST" : "GET"), headers, ca: opts.ca},
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () =>
            resolve(toResponse(res.statusCode ?? 0, res.headers["content-type"], Buffer.concat(chunks).toString()))
          );
        }
      );
      req.on("error", reject);
      req.end(body);
    });
  }
  return fetch(url, {method: opts.method ?? (body ? "POST" : "GET"), headers, body}).then(async (res) =>
    toResponse(res.status, res.headers.get("content-type") ?? undefined, await res.text())
  );
}

function toResponse(status: number, contentType: string | undefined, text: string): TestResponse {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return {status, contentType: contentType ?? "", text, json};
}

/**
 * Self-signed certificate for 127.0.0.1 and localhost, made with the system `openssl`.
 * `names`: more DNS names the certificate is valid for.
 */
export function makeTlsFixture(names: string[] = []): {cert: string; key: string; dir: string} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-signer-tls-"));
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      path.join(dir, "key.pem"),
      "-out",
      path.join(dir, "cert.pem"),
      "-days",
      "2",
      "-subj",
      "/CN=remote-signer-test",
      "-addext",
      `subjectAltName=${["IP:127.0.0.1", "DNS:localhost", ...names.map((name) => `DNS:${name}`)].join(",")}`,
    ],
    {stdio: "ignore"}
  );
  return {
    cert: fs.readFileSync(path.join(dir, "cert.pem"), "utf8"),
    key: fs.readFileSync(path.join(dir, "key.pem"), "utf8"),
    dir,
  };
}
