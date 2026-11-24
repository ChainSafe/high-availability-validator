// Disposable keys only. Run from this admin directory after building the TypeScript packages.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {randomBytes} from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import {createRequire} from "node:module";
import {isIP} from "node:net";
import path from "node:path";
import {fileURLToPath} from "node:url";

const app = new URL("../../../../../packages/remote-signer/", import.meta.url);
const requireApp = createRequire(new URL("package.json", app));
const {PublicKey, SecretKey, Signature, verify} = requireApp("@chainsafe/blst");
// These packages expose import-only entrypoints; resolve from the application's pnpm links.
const {ssz} = await import(new URL("node_modules/@lodestar/types/lib/index.js", app));
const {createBeaconConfig} = await import(new URL("node_modules/@lodestar/config/lib/index.js", app));
const {DOMAIN_BEACON_PROPOSER} = await import(new URL("node_modules/@lodestar/params/lib/index.js", app));
const {getNetworkGenesis, resolveNetwork} = await import(new URL("lib/network.js", app));
const [command, endpointArgument, directory = "runtime"] = process.argv.slice(2);
assert(["prepare", "check", "check-restart"].includes(command),
  "Usage: node smoke.mjs prepare|check|check-restart https://IP:9000 [runtime-directory]");
const endpoint = new URL(endpointArgument);
assert(endpoint.protocol === "https:" && !endpoint.username && !endpoint.password &&
  endpoint.pathname === "/" && !endpoint.search && !endpoint.hash, "Supply an HTTPS origin");
const runtime = path.resolve(directory);
const file = (name) => path.join(runtime, name);
const hex = (bytes) => `0x${Buffer.from(bytes).toString("hex")}`;
const write = (name, data) => fs.writeFileSync(file(name), data, {mode: 0o600, flag: "wx"});

if (command === "prepare") {
  // Never overwrite a previous test's keys or its evidence of durable signing.
  fs.mkdirSync(runtime, {mode: 0o700});
  const secret = SecretKey.fromKeygen(randomBytes(32));
  const pubkey = hex(secret.toPublicKey().toBytes());
  const passphrase = randomBytes(32).toString("base64url");
  write("runtime.env", `REMOTE_SIGNER_PASSPHRASE=${passphrase}\n`);
  write("signing-token.txt", `${randomBytes(32).toString("base64url")}\n`);

  assert(isIP(endpoint.hostname) === 4 || /^[a-zA-Z0-9.-]+$/.test(endpoint.hostname),
    "Use an IPv4 address or DNS hostname for the test certificate");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "7",
    "-keyout", file("server.key"), "-out", file("server.crt"), "-subj", "/CN=disposable-signer-test",
    "-addext", `subjectAltName=${isIP(endpoint.hostname) ? "IP" : "DNS"}:${endpoint.hostname}`],
    {stdio: "pipe"});
  fs.chmodSync(file("server.key"), 0o600);

  // Exercise the same bundle CLI used by an operator. This keystore is never deposited on-chain.
  const {Keystore} = requireApp("@chainsafe/bls-keystore");
  const password = randomBytes(32).toString("base64url");
  const keystore = await Keystore.create(password, secret.toBytes(), secret.toPublicKey().toBytes(), "");
  write("keystore.json", keystore.stringify());
  write("keystore-password.txt", password);
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL("bin/remote-signer.js", app)),
      "bundle", "create", "--out", file("bundle.json"), "--network", "hoodi",
      "--store.type", "file", "--store.dir", "/data", "--importKeystores", file("keystore.json"),
      "--importKeystoresPassword", file("keystore-password.txt"), "--api.tls.cert", file("server.crt"),
      "--api.tls.key", file("server.key"), "--api.token.signing", file("signing-token.txt")],
      {env: {...process.env, REMOTE_SIGNER_PASSPHRASE: passphrase}, stdio: "pipe"});
  } finally {
    fs.unlinkSync(file("keystore.json"));
    fs.unlinkSync(file("keystore-password.txt"));
  }

  const network = {chainConfig: "hoodi", ...getNetworkGenesis("hoodi")};
  const resolved = resolveNetwork(network);
  const config = createBeaconConfig(resolved.chainConfig, resolved.genesisValidatorsRoot);
  const slot = Math.floor((Date.now() - network.genesisTime * 1000) / config.SLOT_DURATION_MS) - 1;
  const fork = config.getForkInfo(slot);
  const block = (byte) => {
    const header = {slot, proposerIndex: 0, parentRoot: new Uint8Array(32),
      stateRoot: new Uint8Array(32), bodyRoot: new Uint8Array(32).fill(byte)};
    return {
      type: "BLOCK_V2",
      fork_info: {fork: {previous_version: hex(fork.prevVersion), current_version: hex(fork.version),
        epoch: String(Math.floor(slot / 32))}, genesis_validators_root: network.genesisValidatorsRoot},
      signingRoot: hex(ssz.phase0.SigningData.hashTreeRoot({
        objectRoot: ssz.phase0.BeaconBlockHeader.hashTreeRoot(header),
        domain: config.getDomain(slot, DOMAIN_BEACON_PROPOSER),
      })),
      beacon_block: {version: config.getForkName(slot).toUpperCase(),
        block_header: ssz.phase0.BeaconBlockHeader.toJson(header)},
    };
  };
  write("smoke.json", JSON.stringify({endpoint: endpoint.origin, pubkey, block: block(1), conflict: block(2)}, null, 2));
  console.log(`Prepared one fresh Hoodi test key and private runtime files in ${runtime}.`);
} else {
  const fixture = JSON.parse(fs.readFileSync(file("smoke.json"), "utf8"));
  assert.equal(endpoint.origin, fixture.endpoint, "Use the endpoint this runtime was prepared for");
  const ca = fs.readFileSync(file("server.crt"));
  const token = fs.readFileSync(file("signing-token.txt"), "utf8").trim();
  const request = (route, {body, bearer} = {}) => new Promise((resolve, reject) => {
    const req = https.request(new URL(route, endpoint), {
      ca, rejectUnauthorized: true, method: body ? "POST" : "GET",
      headers: {Accept: "application/json", ...(body ? {"Content-Type": "application/json"} : {}),
        ...(bearer ? {Authorization: `Bearer ${bearer}`} : {})},
    }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        data += chunk;
        if (data.length > 1024 * 1024) res.destroy(new Error("Oversized API response"));
      });
      res.on("error", reject);
      res.on("end", () => resolve({status: res.statusCode, data}));
    });
    const deadline = setTimeout(() => req.destroy(new Error("API timeout")), 15000);
    req.on("close", () => clearTimeout(deadline));
    req.on("error", reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
  const expectStatus = (response, status) => assert.equal(response.status, status, `Expected HTTP ${status}`);
  expectStatus(await request("/upcheck"), 200);
  expectStatus(await request("/healthcheck"), 200);
  expectStatus(await request("/api/v1/eth2/publicKeys"), 401);
  expectStatus(await request("/api/v1/eth2/publicKeys", {bearer: randomBytes(32).toString("base64url")}), 401);
  const keys = await request("/api/v1/eth2/publicKeys", {bearer: token});
  expectStatus(keys, 200);
  assert.deepEqual(JSON.parse(keys.data), [fixture.pubkey]);
  const route = `/api/v1/eth2/sign/${fixture.pubkey}`;
  expectStatus(await request(route, {body: fixture.block}), 401);
  const sign = (body) => request(route, {body, bearer: token});

  let previous;
  if (command === "check-restart") {
    previous = JSON.parse(fs.readFileSync(file("receipt.json"), "utf8"));
    assert.equal(previous.pubkey, fixture.pubkey);
    assert.equal(previous.signingRoot, fixture.block.signingRoot);
    // Must precede a retry: retrying first could recreate a lost slashing record and hide data loss.
    expectStatus(await sign(fixture.conflict), 412);
  }
  const signed = await sign(fixture.block);
  expectStatus(signed, 200);
  const signature = JSON.parse(signed.data).signature;
  assert(verify(Buffer.from(fixture.block.signingRoot.slice(2), "hex"),
    PublicKey.fromHex(fixture.pubkey), Signature.fromHex(signature)), "Invalid BLS signature");
  if (previous) assert.equal(signature, previous.signature);
  const retry = await sign(fixture.block);
  expectStatus(retry, 200);
  assert.equal(JSON.parse(retry.data).signature, signature);
  expectStatus(await sign(fixture.conflict), 412);
  if (command === "check" && !fs.existsSync(file("receipt.json"))) {
    write("receipt.json", JSON.stringify({pubkey: fixture.pubkey, signingRoot: fixture.block.signingRoot, signature}));
  }
  console.log(`PASS: verified TLS, authentication, public key, BLS signature, retry and double-sign refusal${previous ? " after restart" : ""}.`);
}
