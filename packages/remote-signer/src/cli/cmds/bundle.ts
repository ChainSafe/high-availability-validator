import {randomBytes} from "node:crypto";
import fs from "node:fs";
import {CliCommand, CliCommandOptions} from "@lodestar/utils";
import {hashToken} from "../../api/auth.js";
import {
  AWS_KMS_TYPE,
  AwsKmsOfflineWrap,
  PassphraseKeyRelease,
  createBundle,
  newAwsKmsHeader,
  parseBundleFile,
  readKmsPublicKey,
} from "../../bundle/index.js";
import {validateClock} from "../../bundle/payload.js";
import {bundleUriToPath} from "../../bundle/secretSource.js";
import {BundleFile, BundlePayload} from "../../bundle/types.js";
import {PayloadArgs, payloadFromArgs, payloadOptions} from "../payloadArgs.js";

export type BundleCreateArgs = PayloadArgs & {
  out: string;
  force: boolean;
  "keyRelease.type": string;
  "keyRelease.keyArn"?: string;
  "keyRelease.publicKey"?: string;
  "keyRelease.publicKeySha256"?: string;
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
      "attested image. The bundle is made offline from the key's public key: no network, no AWS credentials",
    type: "string",
    choices: ["passphrase", AWS_KMS_TYPE],
    default: "passphrase",
    group: "keyRelease",
  },
  "keyRelease.keyArn": {
    description: "aws-kms: key ARN of the RSA_4096 KMS key (not an alias)",
    type: "string",
    group: "keyRelease",
  },
  "keyRelease.publicKey": {
    description:
      "aws-kms: file with the KMS key's public key. The output of aws kms get-public-key, or its PublicKey as " +
      "PEM, DER or base64",
    type: "string",
    group: "keyRelease",
  },
  "keyRelease.publicKeySha256": {
    description:
      "aws-kms: SHA-256 of the DER public key, lower-case hex, as read on the connected machine. Not copied " +
      "from the same medium as the public key file",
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

const KMS_FLAGS = ["keyRelease.keyArn", "keyRelease.publicKey", "keyRelease.publicKeySha256"] as const;

/**
 * Decides from the flags how the new bundle will be encrypted, and checks them, before
 * anything is generated or written. Returns the step that encrypts the finished payload.
 */
function planEncryption(args: BundleCreateArgs): (payload: BundlePayload) => Promise<BundleFile> {
  if (args["keyRelease.type"] !== AWS_KMS_TYPE) {
    const kmsFlags = KMS_FLAGS.filter((name) => args[name] !== undefined);
    if (kmsFlags.length > 0) {
      throw new Error(`${kmsFlags.map((n) => `--${n}`).join(", ")} needs --keyRelease.type ${AWS_KMS_TYPE}`);
    }
    return (payload) => createBundle(payload, new PassphraseKeyRelease(), PassphraseKeyRelease.newHeader());
  }

  const keyArn = args["keyRelease.keyArn"];
  const publicKeyPath = args["keyRelease.publicKey"];
  const fingerprint = args["keyRelease.publicKeySha256"];
  if (keyArn === undefined || publicKeyPath === undefined || fingerprint === undefined) {
    throw new Error(
      `--keyRelease.type ${AWS_KMS_TYPE} needs --keyRelease.keyArn, --keyRelease.publicKey and --keyRelease.publicKeySha256`
    );
  }
  const header = newAwsKmsHeader(keyArn);
  // Refuses the file here if its fingerprint is not the one the operator typed
  const wrapper = new AwsKmsOfflineWrap(fs.readFileSync(publicKeyPath), fingerprint);
  wrapper.assertKey(keyArn);
  return (payload) => createBundle(payload, wrapper, header);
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
        "bundle create --out bundle.json --keyRelease.type aws-kms " +
        "--keyRelease.keyArn arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab " +
        "--keyRelease.publicKey ./public-key.json --keyRelease.publicKeySha256 <64 hex digits> " +
        "--network hoodi --importKeystores ./keystores --importKeystoresPassword ./password.txt",
      description: "Offline: the one bundle of a signer whose data key AWS KMS releases",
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

type BundleFingerprintArgs = {publicKey: string};

export const bundleFingerprint: CliCommand<BundleFingerprintArgs, Record<never, never>, {sha256: string}> = {
  command: "fingerprint <publicKey>",
  describe:
    "Print the SHA-256 fingerprint of an AWS KMS public key file, to compare between the connected machine " +
    "and the one that makes the bundles. No network",
  options: {
    publicKey: {
      description: "The output of aws kms get-public-key, or its PublicKey as PEM, DER or base64",
      type: "string",
      demandOption: true,
    },
  },
  handler: async (args) => {
    const {sha256, keyArn} = readKmsPublicKey(fs.readFileSync(args.publicKey));
    console.log(`SHA-256 of the DER public key: ${sha256}`);
    if (keyArn !== undefined) console.log(`KMS key named in the file:     ${keyArn}`);
    return {sha256};
  },
};

export const bundle: CliCommand = {
  command: "bundle <command>",
  describe: "Create and inspect encrypted bundles. Run on an operator machine",
  subcommands: [bundleCreate, bundleInspect, bundleFingerprint],
};
