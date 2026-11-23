import {randomBytes} from "node:crypto";
import fs from "node:fs";
import {CliCommand, CliCommandOptions} from "@lodestar/utils";
import {hashToken} from "../../api/auth.js";
import {PassphraseKeyRelease, createBundle, parseBundleFile} from "../../bundle/index.js";
import {validatePayload} from "../../bundle/payload.js";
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
  "store.host"?: string;
  "store.port"?: number;
  "store.database"?: string;
  "store.user"?: string;
  "store.passwordFile"?: string;
  "store.tls.ca"?: string;
  "store.tls.serverName"?: string;
  "store.slashingTable"?: string;
  "store.historyTable"?: string;
  "api.generateTokens": boolean;
};

const POSTGRES_ARGS = [
  "store.host",
  "store.port",
  "store.database",
  "store.user",
  "store.passwordFile",
  "store.tls.ca",
  "store.tls.serverName",
  "store.slashingTable",
  "store.historyTable",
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
    choices: ["file", "postgres", "memory"],
    group: "store",
  },
  "store.dir": {description: "Directory of the file store, on the signer machine", type: "string", group: "store"},
  "store.host": {description: "postgres: server DNS name or IP address", type: "string", group: "store"},
  "store.port": {description: "postgres: server port. Default 5432", type: "number", group: "store"},
  "store.database": {description: "postgres: database name", type: "string", group: "store"},
  "store.user": {description: "postgres: role the signer logs in as", type: "string", group: "store"},
  "store.passwordFile": {
    description: "postgres: file with the password of that role, on one line",
    type: "string",
    group: "store",
  },
  "store.tls.ca": {
    description: "postgres: PEM file of the certificate authorities trusted for the server. Enables TLS",
    type: "string",
    group: "store",
  },
  "store.tls.serverName": {
    description: "postgres: name or IP address the server certificate must be valid for. Default: the host",
    type: "string",
    group: "store",
  },
  "store.slashingTable": {
    description: "postgres: slashing records table. Default slashing_records",
    type: "string",
    group: "store",
  },
  "store.historyTable": {
    description: "postgres: signing history table. Default signing_history",
    type: "string",
    group: "store",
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
  const postgresArgs = POSTGRES_ARGS.filter((name) => args[name] !== undefined);
  if (type !== "postgres" && postgresArgs.length > 0) {
    throw new Error(`${postgresArgs.map((name) => `--${name}`).join(", ")} need --store.type postgres`);
  }

  switch (type) {
    case undefined:
      return undefined;
    case "memory":
      return {type: "memory"};
    case "file":
      if (args["store.dir"] === undefined) throw new Error("--store.dir is required with --store.type file");
      return {type: "file", dir: args["store.dir"]};
    case "postgres": {
      for (const name of ["store.host", "store.database", "store.user", "store.passwordFile"] as const) {
        if (args[name] === undefined) throw new Error(`--${name} is required with --store.type postgres`);
      }
      if (args["store.tls.serverName"] !== undefined && args["store.tls.ca"] === undefined) {
        throw new Error("--store.tls.serverName needs --store.tls.ca");
      }
      const caFile = args["store.tls.ca"];
      const store = {
        type: "postgres",
        host: args["store.host"],
        port: args["store.port"] ?? 5432,
        database: args["store.database"],
        user: args["store.user"],
        // The password is never a flag: flags show in the process list and the shell history
        password: readPasswordFile(args["store.passwordFile"] as string),
        tls:
          caFile === undefined
            ? undefined
            : {ca: fs.readFileSync(caFile, "utf8"), serverName: args["store.tls.serverName"]},
        slashingTable: args["store.slashingTable"],
        historyTable: args["store.historyTable"],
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
