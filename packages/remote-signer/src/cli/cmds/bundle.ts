import {randomBytes} from "node:crypto";
import fs from "node:fs";
import {CliCommand, CliCommandOptions} from "@lodestar/utils";
import {hashToken} from "../../api/auth.js";
import {PassphraseKeyRelease, createBundle, parseBundleFile} from "../../bundle/index.js";
import {validateClock, validatePayload} from "../../bundle/payload.js";
import {bundleUriToPath} from "../../bundle/secretSource.js";
import {BundlePayload, StorePayload} from "../../bundle/types.js";
import {readPasswordFile} from "../../keys.js";
import {PayloadArgs, payloadFromArgs, payloadOptions} from "../payloadArgs.js";

type BundleCreateArgs = PayloadArgs & {
  out: string;
  force: boolean;
  "keyRelease.type": string;
  "store.type"?: string;
  "store.dir"?: string;
  "store.region"?: string;
  "store.slashingTable"?: string;
  "store.historyTable"?: string;
  "store.endpoint"?: string;
  "store.ca"?: string;
  "store.accessKeyId"?: string;
  "store.secretAccessKeyFile"?: string;
  "store.sessionTokenFile"?: string;
  "clock.sources"?: string;
  "api.generateTokens": boolean;
};

/** Flags that only describe a DynamoDB store */
const DYNAMODB_ARGS = [
  "store.region",
  "store.slashingTable",
  "store.historyTable",
  "store.endpoint",
  "store.ca",
  "store.accessKeyId",
  "store.secretAccessKeyFile",
  "store.sessionTokenFile",
] as const;

const bundleCreateOptions: CliCommandOptions<BundleCreateArgs> = {
  ...payloadOptions,
  out: {description: "Bundle file to write", type: "string", demandOption: true},
  force: {description: "Overwrite `out` if it exists", type: "boolean", default: false},
  "keyRelease.type": {
    description:
      "How the signer unwraps the bundle. passphrase: from the environment variable REMOTE_SIGNER_PASSPHRASE",
    type: "string",
    choices: ["passphrase"],
    default: "passphrase",
  },
  "store.type": {
    description: "Slashing store backend. memory keeps nothing across a restart: tests only",
    type: "string",
    choices: ["file", "dynamodb", "memory"],
    group: "store",
  },
  "store.dir": {description: "Directory of the file store, on the signer machine", type: "string", group: "store"},
  "store.region": {description: "dynamodb: AWS Region of the tables, e.g. eu-west-1", type: "string", group: "store"},
  "store.slashingTable": {description: "dynamodb: table of the slashing records", type: "string", group: "store"},
  "store.historyTable": {
    description: "dynamodb: table of the signing history. Always another table than the slashing records'",
    type: "string",
    group: "store",
  },
  "store.endpoint": {
    description:
      "dynamodb: https://host[:port] of a VPC endpoint or of DynamoDB Local. Default: the public endpoint of the Region",
    type: "string",
    group: "store",
  },
  "store.ca": {
    description:
      "dynamodb: PEM file of the root certificates trusted for the endpoint. Default: the roots built into Node.js",
    type: "string",
    group: "store",
  },
  "store.accessKeyId": {
    description: "dynamodb: ID of the access key the signer uses for the tables",
    type: "string",
    group: "store",
  },
  "store.secretAccessKeyFile": {
    description: "dynamodb: file with the secret of that access key, on one line",
    type: "string",
    group: "store",
  },
  "store.sessionTokenFile": {
    description: "dynamodb: file with the session token, when the access key is a temporary one",
    type: "string",
    group: "store",
  },
  "clock.sources": {
    description:
      "JSON file: an array of 4 to 16 NTS time sources, {operator, host, port?, ntpServers?, ca?}, one per organisation. " +
      "The signer then takes time from these and not from its host. Default: the host clock, or built-in sources in a TEE",
    type: "string",
    group: "clock",
  },
  "api.generateTokens": {
    description: "Generate one signing and one admin bearer token and print each once",
    type: "boolean",
    default: false,
    group: "api",
  },
};

/** Returns the generated tokens, for tests. The CLI prints them. */
export const bundleCreate: CliCommand<BundleCreateArgs, Record<never, never>, {signing?: string; admin?: string}> = {
  command: "create",
  describe: "Build an encrypted bundle. A bundle holds only the fields its flags describe",
  examples: [
    {
      command:
        "bundle create --out bundle.json --network hoodi --store.type file --store.dir /data " +
        "--importKeystores ./keystores --importKeystoresPassword ./password.txt",
      description: "One bundle with everything the signer needs",
    },
  ],
  options: bundleCreateOptions,
  handler: async (args) => {
    const payload: BundlePayload = payloadFromArgs(args);

    const store = storeFromArgs(args);
    if (store !== undefined) payload.store = store;

    if (args["clock.sources"] !== undefined) {
      let sources: unknown;
      try {
        sources = JSON.parse(fs.readFileSync(args["clock.sources"], "utf8"));
      } catch (e) {
        throw new Error(`--clock.sources is not a readable JSON file: ${(e as Error).message}`);
      }
      payload.clock = validateClock({sources});
    }

    const tokens: {signing?: string; admin?: string} = {};
    if (args["api.generateTokens"]) {
      tokens.signing = randomBytes(32).toString("base64url");
      tokens.admin = randomBytes(32).toString("base64url");
      const auth = payload.api?.auth ?? {};
      payload.api = {
        ...payload.api,
        auth: {
          signing: [...(auth.signing ?? []), hashToken(tokens.signing)],
          admin: [...(auth.admin ?? []), hashToken(tokens.admin)],
        },
      };
    }

    if (Object.keys(payload).length === 0) throw new Error("Nothing to bundle: no content flags were given");

    const bundle = await createBundle(payload, new PassphraseKeyRelease(), PassphraseKeyRelease.newHeader());
    // Mode 0600 and no overwrite by default: a bundle replaces another only on purpose
    fs.writeFileSync(args.out, `${JSON.stringify(bundle, null, 2)}\n`, {mode: 0o600, flag: args.force ? "w" : "wx"});
    // `mode` only applies to a new file: an overwritten one would keep its old permissions
    fs.chmodSync(args.out, 0o600);

    console.log(
      `Wrote ${args.out}: ${Object.keys(payload).join(", ")}${payload.keys ? ` (${payload.keys.length} keys)` : ""}`
    );
    if (tokens.signing !== undefined && tokens.admin !== undefined) {
      console.log("Bearer tokens, shown once. The bundle holds only their hashes.");
      console.log(`  signing: ${tokens.signing}`);
      console.log(`  admin:   ${tokens.admin}`);
    }
    return tokens;
  },
};

function storeFromArgs(args: BundleCreateArgs): StorePayload | undefined {
  const type = args["store.type"];
  if (type !== "file" && args["store.dir"] !== undefined) throw new Error("--store.dir needs --store.type file");
  const dynamoDbArgs = DYNAMODB_ARGS.filter((name) => args[name] !== undefined);
  if (type !== "dynamodb" && dynamoDbArgs.length > 0) {
    throw new Error(`${dynamoDbArgs.map((name) => `--${name}`).join(", ")} need --store.type dynamodb`);
  }

  switch (type) {
    case undefined:
      return undefined;
    case "memory":
      return {type: "memory"};
    case "file":
      if (args["store.dir"] === undefined) throw new Error("--store.dir is required with --store.type file");
      return {type: "file", dir: args["store.dir"]};
    case "dynamodb": {
      for (const name of [
        "store.region",
        "store.slashingTable",
        "store.historyTable",
        "store.accessKeyId",
        "store.secretAccessKeyFile",
      ] as const) {
        if (args[name] === undefined) throw new Error(`--${name} is required with --store.type dynamodb`);
      }
      const caFile = args["store.ca"];
      const sessionTokenFile = args["store.sessionTokenFile"];
      const store = {
        type: "dynamodb",
        region: args["store.region"],
        slashingTable: args["store.slashingTable"],
        historyTable: args["store.historyTable"],
        endpoint: args["store.endpoint"],
        ca: caFile === undefined ? undefined : fs.readFileSync(caFile, "utf8"),
        credentials: {
          accessKeyId: args["store.accessKeyId"],
          // The secret is never a flag: flags show in the process list and the shell history
          secretAccessKey: readPasswordFile(args["store.secretAccessKeyFile"] as string),
          sessionToken: sessionTokenFile === undefined ? undefined : readPasswordFile(sessionTokenFile),
        },
      };
      // Same checks the signer runs after decryption: a bad value fails here, not at boot.
      // JSON drops the undefined fields.
      return validatePayload({store: JSON.parse(JSON.stringify(store))}).store;
    }
    default:
      throw new Error(`Unknown --store.type ${type}`);
  }
}

type BundleInspectArgs = {bundle: string};

export const bundleInspect: CliCommand<BundleInspectArgs> = {
  command: "inspect <bundle>",
  describe: "Print a bundle's header. No decryption",
  options: {bundle: {description: "Bundle file", type: "string", demandOption: true}},
  handler: async (args) => {
    const bundle = parseBundleFile(new Uint8Array(fs.readFileSync(bundleUriToPath(args.bundle))));
    const header = {
      keyRelease: bundle.keyRelease,
      encryptedDataKeyBytes: bundle.encryptedDataKey.length,
      nonceBytes: bundle.nonce.length,
      ciphertextBytes: bundle.ciphertext.length,
    };
    console.log(JSON.stringify(header, null, 2));
    return header;
  },
};

export const bundle: CliCommand = {
  command: "bundle <command>",
  describe: "Create and inspect encrypted bundles. Run on an operator machine",
  subcommands: [bundleCreate, bundleInspect],
};
