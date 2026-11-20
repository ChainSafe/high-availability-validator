import {randomBytes} from "node:crypto";
import fs from "node:fs";
import {CliCommand, CliCommandOptions} from "@lodestar/utils";
import {hashToken} from "../../api/auth.js";
import {OfflineAwsKmsKeyRelease, PassphraseKeyRelease, createBundle, parseBundleFile} from "../../bundle/index.js";
import {bundleUriToPath} from "../../bundle/secretSource.js";
import {BundleFile, BundlePayload} from "../../bundle/types.js";
import {PayloadArgs, payloadFromArgs, payloadOptions} from "../payloadArgs.js";

type BundleCreateArgs = PayloadArgs & {
  out: string;
  force: boolean;
  "keyRelease.type": string;
  "keyRelease.keyArn"?: string;
  "keyRelease.publicKey"?: string;
  "keyRelease.publicKeySha256"?: string;
  "store.type"?: string;
  "store.dir"?: string;
  "api.generateTokens": boolean;
};

const bundleCreateOptions: CliCommandOptions<BundleCreateArgs> = {
  ...payloadOptions,
  out: {description: "Bundle file to write", type: "string", demandOption: true},
  force: {description: "Overwrite `out` if it exists", type: "boolean", default: false},
  "keyRelease.type": {
    description: "passphrase: REMOTE_SIGNER_PASSPHRASE; aws-kms: offline RSA public-key encryption",
    type: "string",
    choices: ["passphrase", "aws-kms"],
    default: "passphrase",
  },
  "keyRelease.keyArn": {description: "Exact KMS RSA-4096 key ARN (not an alias)", type: "string"},
  "keyRelease.publicKey": {description: "Offline PEM public-key file", type: "string"},
  "keyRelease.publicKeySha256": {
    description: "Independently verified lowercase SHA-256 of the public key SPKI DER",
    type: "string",
  },
  "store.type": {description: "Slashing store backend", type: "string", choices: ["file", "memory"], group: "store"},
  "store.dir": {description: "Directory of the file store, on the signer machine", type: "string", group: "store"},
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
      description: "Development bundle; use separate objects and keys for production secret categories",
    },
  ],
  options: bundleCreateOptions,
  handler: async (args) => {
    const payload: BundlePayload = payloadFromArgs(args);

    if (args["store.type"] === "file") {
      if (args["store.dir"] === undefined) throw new Error("--store.dir is required with --store.type file");
      payload.store = {type: "file", dir: args["store.dir"]};
    } else if (args["store.type"] === "memory") {
      payload.store = {type: "memory"};
    } else if (args["store.dir"] !== undefined) {
      throw new Error("--store.dir needs --store.type file");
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

    const kms = args["keyRelease.type"] === "aws-kms";
    const keyArn = args["keyRelease.keyArn"];
    const publicKeyPath = args["keyRelease.publicKey"];
    const fingerprint = args["keyRelease.publicKeySha256"];
    let bundle: BundleFile;
    if (kms) {
      if (!keyArn || !publicKeyPath || !fingerprint) {
        throw new Error(
          "aws-kms creation requires --keyRelease.keyArn, --keyRelease.publicKey and --keyRelease.publicKeySha256"
        );
      }
      bundle = await createBundle(
        payload,
        new OfflineAwsKmsKeyRelease(fs.readFileSync(publicKeyPath, "utf8"), fingerprint),
        {
          type: "aws-kms",
          keyArn,
          encryptionAlgorithm: "RSAES_OAEP_SHA_256",
        }
      );
    } else {
      if (keyArn !== undefined || publicKeyPath !== undefined || fingerprint !== undefined) {
        throw new Error("KMS key options require --keyRelease.type aws-kms");
      }
      bundle = await createBundle(payload, new PassphraseKeyRelease(), PassphraseKeyRelease.newHeader());
    }
    // Mode 0600 and no overwrite by default: a bundle replaces another only on purpose
    fs.writeFileSync(args.out, `${JSON.stringify(bundle, null, 2)}\n`, {mode: 0o600, flag: args.force ? "w" : "wx"});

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
