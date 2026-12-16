// Generates an isolated test fixture; never import a funded validator key here.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {randomBytes} from "node:crypto";
import fs from "node:fs";
import {isIP} from "node:net";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {Keystore} from "@chainsafe/bls-keystore";
import {SecretKey} from "@chainsafe/blst";
import {createBeaconConfig} from "@lodestar/config";
import {DOMAIN_BEACON_PROPOSER} from "@lodestar/params";
import {ssz} from "@lodestar/types";
import {getNetworkGenesis, resolveNetwork} from "../../src/network.js";

const app = new URL("../../", import.meta.url);
const [endpointArgument, directory, storeConfigFile] = process.argv.slice(2);
assert(
  endpointArgument && directory,
  "Usage: pnpm exec tsx packages/remote-signer/test/sim/prepare.ts https://HOST /absolute/runtime-directory [dynamodb-config.json]"
);
const endpoint = new URL(endpointArgument);
assert(
  endpoint.protocol === "https:" &&
    !endpoint.username &&
    !endpoint.password &&
    endpoint.pathname === "/" &&
    !endpoint.search &&
    !endpoint.hash,
  "Supply an HTTPS origin"
);
assert(path.isAbsolute(directory), "Use an absolute runtime path");
const runtime = directory;
const file = (name: string): string => path.join(runtime, name);
const hex = (bytes: Uint8Array): string => `0x${Buffer.from(bytes).toString("hex")}`;
const write = (name: string, data: string): void => fs.writeFileSync(file(name), data, {mode: 0o600, flag: "wx"});
let storeArguments = ["--store.type", "file", "--store.dir", "/data"];
if (storeConfigFile) {
  const input = fs.statSync(storeConfigFile);
  assert(input.isFile() && (input.mode & 0o777) === 0o600, "Store configuration must be a private regular file");
  const store = JSON.parse(fs.readFileSync(storeConfigFile, "utf8"));
  assert.deepEqual(Object.keys(store).sort(), [
    "accessKeyId",
    "historyTable",
    "region",
    "secretAccessKeyFile",
    "slashingTable",
  ]);
  assert(
    typeof store.region === "string" && /^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(store.region),
    "Invalid DynamoDB region"
  );
  assert(/^test-[a-z0-9-]+-slashing$/.test(store.slashingTable));
  assert.equal(store.historyTable, store.slashingTable.replace(/-slashing$/, "-history"));
  assert(/^AKIA[A-Z0-9]{16}$/.test(store.accessKeyId), "Use the dedicated disposable store user's key");
  assert(path.isAbsolute(store.secretAccessKeyFile));
  const secretFile = fs.statSync(store.secretAccessKeyFile);
  assert(secretFile.isFile() && (secretFile.mode & 0o777) === 0o600, "Store secret must be a private regular file");
  storeArguments = [
    "--store.type",
    "dynamodb",
    "--store.region",
    store.region,
    "--store.slashingTable",
    store.slashingTable,
    "--store.historyTable",
    store.historyTable,
    "--store.accessKeyId",
    store.accessKeyId,
    "--store.secretAccessKeyFile",
    store.secretAccessKeyFile,
  ];
}

// Never overwrite a previous test's keys or its evidence of durable signing.
fs.mkdirSync(runtime, {mode: 0o700});
const secret = SecretKey.fromKeygen(randomBytes(32));
const pubkey = hex(secret.toPublicKey().toBytes());
const passphrase = randomBytes(32).toString("base64url");
write("runtime.env", `REMOTE_SIGNER_PASSPHRASE=${passphrase}\n`);
write("signing-token.txt", `${randomBytes(32).toString("base64url")}\n`);

assert(
  isIP(endpoint.hostname) === 4 || /^[a-zA-Z0-9.-]+$/.test(endpoint.hostname),
  "Use an IPv4 address or DNS hostname for the test certificate"
);
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "7",
    "-keyout",
    file("server.key"),
    "-out",
    file("server.crt"),
    "-subj",
    "/CN=disposable-signer-test",
    "-addext",
    `subjectAltName=${isIP(endpoint.hostname) ? "IP" : "DNS"}:${endpoint.hostname}`,
  ],
  {stdio: "pipe"}
);
fs.chmodSync(file("server.key"), 0o600);

// Exercise the same bundle CLI used by an operator. This keystore is never deposited on-chain.
const password = randomBytes(32).toString("base64url");
const keystore = await Keystore.create(password, secret.toBytes(), secret.toPublicKey().toBytes(), "");
write("keystore.json", keystore.stringify());
write("keystore-password.txt", password);
try {
  execFileSync(
    process.execPath,
    [
      fileURLToPath(new URL("bin/remote-signer.js", app)),
      "bundle",
      "create",
      "--out",
      file("bundle.json"),
      "--network",
      "hoodi",
      ...storeArguments,
      "--importKeystores",
      file("keystore.json"),
      "--importKeystoresPassword",
      file("keystore-password.txt"),
      "--api.tls.cert",
      file("server.crt"),
      "--api.tls.key",
      file("server.key"),
      "--api.token.signing",
      file("signing-token.txt"),
    ],
    {env: {...process.env, REMOTE_SIGNER_PASSPHRASE: passphrase}, stdio: "pipe"}
  );
} finally {
  fs.unlinkSync(file("keystore.json"));
  fs.unlinkSync(file("keystore-password.txt"));
}

const network = {chainConfig: "hoodi", ...getNetworkGenesis("hoodi")};
const resolved = resolveNetwork(network);
const config = createBeaconConfig(resolved.chainConfig, resolved.genesisValidatorsRoot);
const slot = Math.floor((Date.now() - network.genesisTime * 1000) / config.SLOT_DURATION_MS) - 1;
const fork = config.getForkInfo(slot);
const block = (byte: number) => {
  const header = {
    slot,
    proposerIndex: 0,
    parentRoot: new Uint8Array(32),
    stateRoot: new Uint8Array(32),
    bodyRoot: new Uint8Array(32).fill(byte),
  };
  return {
    type: "BLOCK_V2",
    fork_info: {
      fork: {
        previous_version: hex(fork.prevVersion),
        current_version: hex(fork.version),
        epoch: String(Math.floor(slot / 32)),
      },
      genesis_validators_root: network.genesisValidatorsRoot,
    },
    signingRoot: hex(
      ssz.phase0.SigningData.hashTreeRoot({
        objectRoot: ssz.phase0.BeaconBlockHeader.hashTreeRoot(header),
        domain: config.getDomain(slot, DOMAIN_BEACON_PROPOSER),
      })
    ),
    beacon_block: {
      version: config.getForkName(slot).toUpperCase(),
      block_header: ssz.phase0.BeaconBlockHeader.toJson(header),
    },
  };
};
write("smoke.json", JSON.stringify({endpoint: endpoint.origin, pubkey, block: block(1), conflict: block(2)}, null, 2));
console.log(`Prepared one fresh Hoodi test key and private runtime files in ${runtime}.`);
