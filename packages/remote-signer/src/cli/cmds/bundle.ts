import {randomBytes} from "node:crypto";
import fs from "node:fs";
import {CliCommand, CliCommandOptions} from "@lodestar/utils";
import {hashToken} from "../../api/auth.js";
import {
  AWS_KMS_TYPE,
  AwsKmsOfflineWrap,
  PassphraseKeyRelease,
  createBundle,
  parseBundleFile,
} from "../../bundle/index.js";
import {validateClock} from "../../bundle/payload.js";
import {bundleUriToPath} from "../../bundle/secretSource.js";
import {BundleFile, BundlePayload} from "../../bundle/types.js";
import {PayloadArgs, payloadFromArgs, payloadOptions} from "../payloadArgs.js";

export type BundleCreateArgs = PayloadArgs & {
  out: string;
  force: boolean;
  "keyRelease.type"?: string;
  "keyRelease.publicKey"?: string;
  "store.type"?: string;
  "store.dir"?: string;
  "clock.sources"?: string;
  "api.generateTokens": boolean;
};

const bundleCreateOptions: CliCommandOptions<BundleCreateArgs> = {
  ...payloadOptions,
  out: {description: "Bundle file to write", type: "string", demandOption: true},
  force: {description: "Overwrite `out` if it exists", type: "boolean", default: false},
  "keyRelease.type": {
    description:
      "How the signer unwraps the bundle. passphrase: from the environment variable REMOTE_SIGNER_PASSPHRASE. " +
      "aws-kms: with the private key of an AWS KMS key, which inside a Nitro enclave KMS uses only for the " +
      "attested image. Default: aws-kms with --keyRelease.publicKey, passphrase without",
    type: "string",
    choices: ["passphrase", AWS_KMS_TYPE],
    group: "keyRelease",
  },
  "keyRelease.publicKey": {
    description:
      "aws-kms: the file that `aws kms get-public-key --key-id <key ARN>` printed for an RSA_4096 KMS key. " +
      "The bundle is encrypted to that key with no network and no AWS credentials",
    type: "string",
    group: "keyRelease",
  },
  "store.type": {
    description: "Slashing store backend. memory keeps nothing across a restart: tests only",
    type: "string",
    choices: ["file", "memory"],
    group: "store",
  },
  "store.dir": {description: "Directory of the file store, on the signer machine", type: "string", group: "store"},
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

/**
 * Decides from the flags how the new bundle will be encrypted, and checks them, before
 * anything is generated or written. Returns the step that encrypts the finished payload.
 */
function planEncryption(args: BundleCreateArgs): (payload: BundlePayload) => Promise<BundleFile> {
  const publicKeyPath = args["keyRelease.publicKey"];
  const type = args["keyRelease.type"] ?? (publicKeyPath === undefined ? "passphrase" : AWS_KMS_TYPE);
  if (type !== AWS_KMS_TYPE) {
    if (publicKeyPath !== undefined) throw new Error(`--keyRelease.publicKey needs --keyRelease.type ${AWS_KMS_TYPE}`);
    return (payload) => createBundle(payload, new PassphraseKeyRelease(), PassphraseKeyRelease.newHeader());
  }
  if (publicKeyPath === undefined) {
    throw new Error(
      `--keyRelease.type ${AWS_KMS_TYPE} needs --keyRelease.publicKey: the file that aws kms get-public-key printed`
    );
  }
  // The file names the KMS key, so the bundle's header comes from it
  const wrapper = new AwsKmsOfflineWrap(fs.readFileSync(publicKeyPath));
  return (payload) => createBundle(payload, wrapper, wrapper.header);
}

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
    {
      command:
        "bundle create --out bundle.json --keyRelease.publicKey ./public-key.json " +
        "--network hoodi --importKeystores ./keystores --importKeystoresPassword ./password.txt",
      description: "The one bundle of a signer in a Nitro enclave, encrypted to an AWS KMS key. Works offline",
    },
  ],
  options: bundleCreateOptions,
  handler: async (args) => {
    // Before anything is read, generated or printed: a bad flag must not cost a set of tokens
    const encrypt = planEncryption(args);
    const payload: BundlePayload = payloadFromArgs(args);

    if (args["store.type"] === "file") {
      if (args["store.dir"] === undefined) throw new Error("--store.dir is required with --store.type file");
      payload.store = {type: "file", dir: args["store.dir"]};
    } else if (args["store.type"] === "memory") {
      payload.store = {type: "memory"};
    } else if (args["store.dir"] !== undefined) {
      throw new Error("--store.dir needs --store.type file");
    }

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

    const bundle = await encrypt(payload);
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
