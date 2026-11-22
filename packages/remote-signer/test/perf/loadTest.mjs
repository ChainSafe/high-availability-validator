#!/usr/bin/env node
// Load test of the built executable with many keys. Not part of any test suite.
//
//   pnpm --filter "./packages/*" build
//   node packages/remote-signer/test/perf/loadTest.mjs [keys=8000] [store=file|memory] [concurrency=256]
//
// Creates a bundle of raw keys, starts `remote-signer start --bundle`, and measures start-up time,
// memory, and the latency of the bursts a validator client produces. Prints one JSON object.
// Results and their reading: specs/performance-optimization.md.

import {spawn} from "node:child_process";
import {execFileSync} from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {SecretKey} from "@chainsafe/blst";
import {ssz} from "@lodestar/types";
import {PassphraseKeyRelease, createBundle} from "../../lib/bundle/index.js";

const KEYS = Number(process.argv[2] ?? 8000);
const STORE = process.argv[3] ?? "file";
const CONCURRENCY = Number(process.argv[4] ?? 256);
const SLOTS_PER_EPOCH = 32;
const BIN = path.resolve(import.meta.dirname, "../../bin/remote-signer.js");
const PASSPHRASE = "load-test";
const GVR = `0x${"42".repeat(32)}`;
const CHAIN_CONFIG = {
  CONFIG_NAME: "loadtest",
  ALTAIR_FORK_EPOCH: "0",
  BELLATRIX_FORK_EPOCH: "0",
  CAPELLA_FORK_EPOCH: "0",
  DENEB_FORK_EPOCH: "0",
  ELECTRA_FORK_EPOCH: "0",
};
const CURRENT_EPOCH = 1000;
const SLOT_SECONDS = 12;
const GENESIS_TIME = Math.floor(Date.now() / 1000) - (CURRENT_EPOCH * SLOTS_PER_EPOCH + 5) * SLOT_SECONDS;
// Electra fork version of the default chain config (mainnet preset): every fork is at epoch 0
const FORK = {previous_version: "0x04000000", current_version: "0x05000000", epoch: "0"};
const FORK_INFO = {fork: FORK, genesis_validators_root: GVR};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-signer-load-"));
const result = {keys: KEYS, store: STORE, concurrency: CONCURRENCY, cpus: os.cpus().length, node: process.version};

function percentile(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function stats(latencies, wallMs, statuses) {
  const sorted = [...latencies].sort((a, b) => a - b);
  return {
    requests: sorted.length,
    wallMs: Math.round(wallMs),
    perSecond: Math.round((sorted.length / wallMs) * 1000),
    p50: +percentile(sorted, 50).toFixed(1),
    p95: +percentile(sorted, 95).toFixed(1),
    p99: +percentile(sorted, 99).toFixed(1),
    max: +sorted[sorted.length - 1].toFixed(1),
    statuses,
  };
}

// ---- keys and bundle ----
let t = performance.now();
const secretKeys = [];
const pubkeys = [];
for (let i = 0; i < KEYS; i++) {
  const ikm = Buffer.alloc(32);
  ikm.writeUInt32BE(i + 1, 28);
  const sk = SecretKey.fromKeygen(ikm);
  secretKeys.push(`0x${Buffer.from(sk.toBytes()).toString("hex")}`);
  pubkeys.push(`0x${Buffer.from(sk.toPublicKey().toBytes()).toString("hex")}`);
}
result.keygenMs = Math.round(performance.now() - t);

const payload = {
  network: {genesisValidatorsRoot: GVR, genesisTime: GENESIS_TIME, chainConfig: CHAIN_CONFIG},
  store: STORE === "memory" ? {type: "memory"} : {type: "file", dir: path.join(dir, "data")},
  keys: secretKeys.map((secretKey) => ({scheme: "bls12381", secretKey})),
};
t = performance.now();
const bundle = await createBundle(payload, new PassphraseKeyRelease(() => PASSPHRASE), PassphraseKeyRelease.newHeader());
const bundleFile = path.join(dir, "bundle.json");
fs.writeFileSync(bundleFile, JSON.stringify(bundle));
result.bundleCreateMs = Math.round(performance.now() - t);
result.bundleBytes = fs.statSync(bundleFile).size;

// ---- start ----
t = performance.now();
const child = spawn(
  process.execPath,
  [BIN, "start", "--bundle", bundleFile, "--port", "0", "--logLevel", "info", ...(STORE === "memory" ? ["--dangerously-insecure"] : [])],
  {env: {...process.env, REMOTE_SIGNER_PASSPHRASE: PASSPHRASE, NO_COLOR: "1"}, stdio: ["ignore", "pipe", "pipe"]}
);
let output = "";
const port = await new Promise((resolve, reject) => {
  const onData = (d) => {
    output += d.toString();
    const m = /Remote signer ready host=\S+ port=(\d+)/.exec(output.replaceAll(",", ""));
    if (m) resolve(Number(m[1]));
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("close", (code) => reject(new Error(`signer exited ${code}:\n${output}`)));
});
result.startMs = Math.round(performance.now() - t);
const rss = () => Math.round(Number(execFileSync("ps", ["-o", "rss=", "-p", String(child.pid)]).toString().trim()) / 1024);
result.rssAfterStartMb = rss();

// ---- client ----
const agent = new http.Agent({keepAlive: true, maxSockets: CONCURRENCY});
function post(pathname, body) {
  const data = Buffer.from(JSON.stringify(body));
  const started = performance.now();
  return new Promise((resolve) => {
    const req = http.request(
      {host: "127.0.0.1", port, path: pathname, method: "POST", agent, headers: {"content-type": "application/json", accept: "application/json", "content-length": data.length}},
      (res) => {
        res.resume();
        res.on("end", () => resolve({status: res.statusCode, ms: performance.now() - started}));
      }
    );
    req.on("error", () => resolve({status: 0, ms: performance.now() - started}));
    req.end(data);
  });
}

/** Fire `bodies.length` requests at once (bounded by the agent's sockets) and collect latencies */
async function burst(keys, makeBody) {
  const started = performance.now();
  const results = await Promise.all(keys.map((pk, i) => post(`/api/v1/eth2/sign/${pk}`, makeBody(pk, i))));
  const statuses = {};
  for (const r of results) statuses[r.status] = (statuses[r.status] ?? 0) + 1;
  return stats(results.map((r) => r.ms), performance.now() - started, statuses);
}

function attestation(epoch) {
  const data = ssz.phase0.AttestationData.defaultValue();
  data.slot = epoch * SLOTS_PER_EPOCH;
  data.source.epoch = epoch - 1;
  data.target.epoch = epoch;
  return () => ({type: "ATTESTATION", fork_info: FORK_INFO, attestation: ssz.phase0.AttestationData.toJson(data)});
}
const randao = () => ({type: "RANDAO_REVEAL", fork_info: FORK_INFO, randao_reveal: {epoch: String(CURRENT_EPOCH)}});
const selection = (slot) => () => ({type: "AGGREGATION_SLOT", fork_info: FORK_INFO, aggregation_slot: {slot: String(slot)}});

const perSlot = Math.ceil(KEYS / SLOTS_PER_EPOCH);
const slotKeys = (i) => pubkeys.slice(i * perSlot, (i + 1) * perSlot);

try {
  // Warm up the connections and the JIT
  await burst(pubkeys.slice(0, Math.min(KEYS, 200)), randao);

  // No store: signing only. The ceiling of one process.
  result.randaoAllKeys = await burst(pubkeys, randao);
  result.selectionProofAllKeys = await burst(pubkeys, selection(CURRENT_EPOCH * SLOTS_PER_EPOCH));

  // What one slot asks for: 1/32 of the keys attest at the same moment.
  // First with no record yet (create), then with a record (read, check, replace).
  result.attestationOneSlotFirst = await burst(slotKeys(0), attestation(CURRENT_EPOCH - 5));
  result.attestationOneSlotNext = await burst(slotKeys(0), attestation(CURRENT_EPOCH - 4));

  // Worst case: every key attests at once (a client catching up, or one slot per epoch by bad luck)
  result.attestationAllKeysFirst = await burst(pubkeys, attestation(CURRENT_EPOCH - 3));
  result.attestationAllKeysNext = await burst(pubkeys, attestation(CURRENT_EPOCH - 2));
  result.rssAfterLoadMb = rss();

  // A whole epoch at one slot per second instead of twelve: sustained rate, records growing
  const sustained = [];
  const started = performance.now();
  for (let slot = 0; slot < SLOTS_PER_EPOCH; slot++) {
    sustained.push(burst(slotKeys(slot), attestation(CURRENT_EPOCH - 1)));
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const slots = await Promise.all(sustained);
  result.epochAtOneSlotPerSecond = {
    wallMs: Math.round(performance.now() - started),
    worstSlotWallMs: Math.max(...slots.map((s) => s.wallMs)),
    worstP99: Math.max(...slots.map((s) => s.p99)),
    non200: slots.reduce((n, s) => n + Object.entries(s.statuses).reduce((m, [k, v]) => m + (k === "200" ? 0 : v), 0), 0),
  };

  if (STORE === "file") {
    const data = path.join(dir, "data");
    result.storeFiles = fs.readdirSync(path.join(data, "slashing", "attestation")).length;
    result.attestationRecordBytes = fs.statSync(path.join(data, "slashing", "attestation", pubkeys[0])).size;
  }

  // Restart with the records in place
  t = performance.now();
  child.kill("SIGTERM");
  await new Promise((resolve) => child.on("close", resolve));
  result.stopMs = Math.round(performance.now() - t);
} finally {
  child.kill("SIGKILL");
  agent.destroy();
  fs.rmSync(dir, {recursive: true, force: true});
}
console.log(JSON.stringify(result, null, 1));
