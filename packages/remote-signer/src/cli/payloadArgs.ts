import fs from "node:fs";
import yaml from "js-yaml";
import {chainConfigToJson} from "@lodestar/config";
import {networksChainConfig} from "@lodestar/config/networks";
import {CliCommandOptions} from "@lodestar/utils";
import {hashToken} from "../api/auth.js";
import {ApiPayload, BundlePayload, NetworkPayload} from "../bundle/types.js";
import {
  findKeystoreFiles,
  readKeystoreFiles,
  readKeystoresDir,
  readPasswordFile,
  readPqKeystoresDir,
} from "../keys.js";
import {getNetworkGenesis, isNetworkName} from "../network.js";
import {parseXmssKeyRange} from "../pq/erc8519.js";

// Flags that describe payload content. `start` (plaintext mode) and `bundle create` share them,
// so the same inputs give the same `SignerConfig` with or without a bundle (06).

export interface PayloadArgs {
  importKeystores?: string[];
  importKeystoresPassword?: string;
  keystoresDir?: string;
  secretsDir?: string;
  "pq.keystoresDir"?: string;
  "pq.secretsDir"?: string;
  "pq.xmssLeaves"?: string;
  "pq.vrfSlots"?: string;
  "pq.xmssCacheUrl"?: string;
  "pq.vrfStateUrl"?: string;
  "pq.initLeafRecords"?: boolean;
  network?: string;
  paramsFile?: string;
  genesisValidatorsRoot?: string;
  genesisTime?: number;
  genesisStateFile?: string;
  "api.tls.cert"?: string;
  "api.tls.key"?: string;
  "api.token.signing"?: string[];
  "api.token.admin"?: string[];
}

export const payloadOptions: CliCommandOptions<PayloadArgs> = {
  importKeystores: {
    alias: ["keystore"],
    description: "Path(s) to a directory or single file path to validator keystores, i.e. Launchpad validators",
    type: "array",
    string: true,
    group: "keys",
  },
  importKeystoresPassword: {
    alias: ["passphraseFile"],
    description: "Path to a file with the password to decrypt all keystores from `importKeystores`",
    type: "string",
    group: "keys",
  },
  keystoresDir: {
    description:
      "Directory of validator keystores with one password file each in `secretsDir`. " +
      "Layouts: <pubkey>/voting-keystore.json + <pubkey> (lodestar), <name>.json + <name>.txt (Teku)",
    type: "string",
    group: "keys",
  },
  secretsDir: {
    description: "Directory of the password files for `keystoresDir`",
    type: "string",
    group: "keys",
  },
  "pq.keystoresDir": {
    description: "Directory of ERC-8519 leanXMSS validator keystores (`0x<40-byte>.json`)",
    type: "string",
    group: "pq",
  },
  "pq.secretsDir": {
    description: "Directory of password files for `pq.keystoresDir` (`0x<40-byte>.txt`)",
    type: "string",
    group: "pq",
  },
  "pq.xmssLeaves": {
    description: "Inclusive XMSS leaf range `first:last` for leanXMSS keys (e.g. `0:8191`)",
    type: "string",
    group: "pq",
  },
  "pq.vrfSlots": {
    description: "Inclusive VRF slot range `first:last` for leanVRF trees (e.g. `0:8191`)",
    type: "string",
    group: "pq",
  },
  "pq.xmssCacheUrl": {
    description: "HTTP Range URL or local path to genesis-tool `.xmss` cache file",
    type: "string",
    group: "pq",
  },
  "pq.vrfStateUrl": {
    description: "HTTP Range URL or local path to genesis-tool `.vrf` state cache file",
    type: "string",
    group: "pq",
  },
  "pq.initLeafRecords": {
    description: "Initialize missing XMSS leaf records at leaf 0 on boot (only safe for keys that never signed)",
    type: "boolean",
    group: "pq",
  },
  network: {
    description: "Name of the Ethereum consensus network",
    type: "string",
    choices: Object.keys(networksChainConfig),
    group: "network",
  },
  paramsFile: {
    description: "Chain config YAML of a custom network. Overrides values of `network`",
    type: "string",
    group: "network",
  },
  genesisValidatorsRoot: {
    description: "0x-hex genesis validators root. Required with `paramsFile` unless `network` is set",
    type: "string",
    group: "network",
  },
  genesisTime: {
    description: "Genesis time, Unix seconds. Required with `paramsFile` unless `network` is set",
    type: "number",
    group: "network",
  },
  genesisStateFile: {
    description: "SSZ genesis state of a custom network: source of the genesis validators root and genesis time",
    type: "string",
    group: "network",
  },
  "api.tls.cert": {
    description: "PEM certificate chain of the API server, leaf first",
    type: "string",
    group: "api",
  },
  "api.tls.key": {
    description: "Unencrypted PKCS#8 PEM private key of the API server",
    type: "string",
    group: "api",
  },
  "api.token.signing": {
    description: "File with one bearer token of the signing role",
    type: "array",
    string: true,
    group: "api",
  },
  "api.token.admin": {
    description: "File with one bearer token of the admin role (voluntary exits)",
    type: "array",
    string: true,
    group: "api",
  },
};

export const PAYLOAD_ARG_NAMES = Object.keys(payloadOptions) as (keyof PayloadArgs)[];

/** A token must be unguessable: at least 32 random bytes in base64url (06) */
const TOKEN = /^[A-Za-z0-9\-_]{43,}$/;

/** Payload fields for the flags that were given. Fields without flags stay absent. */
export function payloadFromArgs(args: PayloadArgs, defaultNetwork?: string): BundlePayload {
  const payload: BundlePayload = {};

  const network = networkFromArgs(args, defaultNetwork);
  if (network !== undefined) payload.network = network;

  const api = apiFromArgs(args);
  if (api !== undefined) payload.api = api;

  if (args.importKeystores !== undefined && args.importKeystores.length > 0) {
    if (args.importKeystoresPassword === undefined) {
      throw new Error("--importKeystoresPassword is required with --importKeystores");
    }
    const files = findKeystoreFiles(args.importKeystores);
    if (files.length === 0) throw new Error(`No keystores found in ${args.importKeystores.join(", ")}`);
    payload.keys = readKeystoreFiles(files, readPasswordFile(args.importKeystoresPassword));
  }

  if ((args.keystoresDir === undefined) !== (args.secretsDir === undefined)) {
    throw new Error("--keystoresDir and --secretsDir must be given together");
  }
  if (args.keystoresDir !== undefined && args.secretsDir !== undefined) {
    const keys = readKeystoresDir(args.keystoresDir, args.secretsDir);
    if (keys.length === 0) throw new Error(`No keystores found in ${args.keystoresDir}`);
    payload.keys = [...(payload.keys ?? []), ...keys];
  }

  if ((args["pq.keystoresDir"] === undefined) !== (args["pq.secretsDir"] === undefined)) {
    throw new Error("--pq.keystoresDir and --pq.secretsDir must be given together");
  }
  if (args["pq.keystoresDir"] !== undefined && args["pq.secretsDir"] !== undefined) {
    if (args["pq.xmssLeaves"] === undefined || args["pq.vrfSlots"] === undefined) {
      throw new Error("--pq.xmssLeaves and --pq.vrfSlots are required with --pq.keystoresDir");
    }
    const xmssLeaves = parseXmssKeyRange(args["pq.xmssLeaves"], "pq.xmssLeaves");
    const vrfSlots = parseXmssKeyRange(args["pq.vrfSlots"], "pq.vrfSlots");
    const pqKeys = readPqKeystoresDir(args["pq.keystoresDir"], args["pq.secretsDir"], {
      xmssLeaves,
      vrfSlots,
      xmssCacheUrl: args["pq.xmssCacheUrl"],
      vrfStateUrl: args["pq.vrfStateUrl"],
    });
    if (pqKeys.length === 0) throw new Error(`No PQ keystores found in ${args["pq.keystoresDir"]}`);
    payload.keys = [...(payload.keys ?? []), ...pqKeys];
  }
  if (args["pq.initLeafRecords"] !== undefined) {
    payload.pq = {initLeafRecords: args["pq.initLeafRecords"]};
  }

  return payload;
}

function networkFromArgs(args: PayloadArgs, defaultNetwork?: string): NetworkPayload | undefined {
  const name = args.network ?? (args.paramsFile === undefined ? defaultNetwork : undefined);
  if (name === undefined && args.paramsFile === undefined) {
    if (
      args.genesisValidatorsRoot !== undefined ||
      args.genesisTime !== undefined ||
      args.genesisStateFile !== undefined
    ) {
      throw new Error("--genesisValidatorsRoot, --genesisTime and --genesisStateFile need --network or --paramsFile");
    }
    return undefined;
  }
  if (name !== undefined && !isNetworkName(name)) throw new Error(`Unknown network: ${name}`);

  const named = name === undefined ? undefined : getNetworkGenesis(name);
  const fromState = args.genesisStateFile === undefined ? undefined : readGenesisState(args.genesisStateFile);
  const genesisValidatorsRoot =
    args.genesisValidatorsRoot?.toLowerCase() ?? fromState?.genesisValidatorsRoot ?? named?.genesisValidatorsRoot;
  const genesisTime = args.genesisTime ?? fromState?.genesisTime ?? named?.genesisTime;
  if (genesisValidatorsRoot === undefined || genesisTime === undefined) {
    throw new Error("--genesisStateFile, or --genesisValidatorsRoot and --genesisTime, is required with --paramsFile");
  }

  let chainConfig: NetworkPayload["chainConfig"];
  if (args.paramsFile === undefined) {
    chainConfig = name as string;
  } else {
    chainConfig = {
      ...(name === undefined ? {} : chainConfigToJson(networksChainConfig[name])),
      ...readParamsFile(args.paramsFile),
    };
  }
  return {genesisValidatorsRoot, genesisTime, chainConfig};
}

/**
 * `BeaconState` starts with `genesis_time: uint64` and `genesis_validators_root: Bytes32` in every
 * fork, both fixed-size, so they are the first 40 bytes of the SSZ encoding.
 */
export function readGenesisState(file: string): {genesisValidatorsRoot: string; genesisTime: number} {
  const head = Buffer.alloc(40);
  const fd = fs.openSync(file, "r");
  try {
    if (fs.readSync(fd, head, 0, 40, 0) !== 40) throw new Error(`Genesis state file ${file} is too short`);
  } finally {
    fs.closeSync(fd);
  }
  const genesisTime = head.readBigUInt64LE(0);
  if (genesisTime > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error(`Genesis state file ${file} is not a beacon state`);
  return {genesisValidatorsRoot: `0x${head.subarray(8, 40).toString("hex")}`, genesisTime: Number(genesisTime)};
}

/** As lodestar: every YAML scalar stays a string, the chain config parser converts them */
function readParamsFile(file: string): Record<string, unknown> {
  const params = yaml.load(fs.readFileSync(file, "utf8"), {schema: yaml.FAILSAFE_SCHEMA});
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw new Error(`Params file ${file} must be a YAML mapping`);
  }
  return params as Record<string, unknown>;
}

function apiFromArgs(args: PayloadArgs): ApiPayload | undefined {
  const api: ApiPayload = {};
  const certFile = args["api.tls.cert"];
  const keyFile = args["api.tls.key"];
  if ((certFile === undefined) !== (keyFile === undefined)) {
    throw new Error("--api.tls.cert and --api.tls.key must be given together");
  }
  if (certFile !== undefined && keyFile !== undefined) {
    api.tls = {cert: fs.readFileSync(certFile, "utf8"), key: fs.readFileSync(keyFile, "utf8")};
  }

  const signing = args["api.token.signing"] ?? [];
  const admin = args["api.token.admin"] ?? [];
  if (signing.length > 0 || admin.length > 0) {
    api.auth = {signing: signing.map(readTokenFile), admin: admin.map(readTokenFile)};
  }
  return api.tls === undefined && api.auth === undefined ? undefined : api;
}

/** Returns the token's hash; the token itself never enters the config */
function readTokenFile(file: string): string {
  const token = fs.readFileSync(file, "utf8").trim();
  if (!TOKEN.test(token)) {
    throw new Error(`Token file ${file} must hold one base64url token of at least 43 characters (32 bytes)`);
  }
  return hashToken(token);
}
