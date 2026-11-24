import {randomBytes} from "node:crypto";
import fs from "node:fs";
import {CliCommand, CliCommandOptions} from "@lodestar/utils";
import {hashToken} from "../../api/auth.js";
import {KmsEncryptClient} from "../../bundle/awsKmsWrap.js";
import {
  AWS_KMS_TYPE,
  AwsKmsWrap,
  KeyRelease,
  PassphraseKeyRelease,
  createBundle,
  newAwsKmsHeader,
  parseBundleFile,
} from "../../bundle/index.js";
import {validateClock} from "../../bundle/payload.js";
import {bundleUriToPath} from "../../bundle/secretSource.js";
import {BundlePayload, KeyReleaseHeader} from "../../bundle/types.js";
import {PayloadArgs, payloadFromArgs, payloadOptions} from "../payloadArgs.js";

export type BundleCreateArgs = PayloadArgs & {
  out: string;
  force: boolean;
  "keyRelease.type": string;
  "keyRelease.keyId"?: string;
  "keyRelease.region"?: string;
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
      "aws-kms: an AWS KMS key; inside a Nitro enclave KMS releases it only to the attested image",
    type: "string",
    choices: ["passphrase", AWS_KMS_TYPE],
    default: "passphrase",
    group: "keyRelease",
  },
  "keyRelease.keyId": {
    description:
      "aws-kms: key ARN of a symmetric encryption KMS key. This machine's AWS credentials need kms:Encrypt on it",
    type: "string",
    group: "keyRelease",
  },
  "keyRelease.region": {
    description: "aws-kms: region of the key. Default: the region in the key ARN",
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

export interface BundleCreateDeps {
  /** The KMS client `--keyRelease.type aws-kms` wraps with. Default: one with this machine's AWS credentials. */
  kmsClient?: KmsEncryptClient;
}

/** What wraps the new bundle's data key, and the header that tells the signer how to unwrap it */
function selectWrap(
  args: BundleCreateArgs,
  deps: BundleCreateDeps
): {keyRelease: Pick<KeyRelease, "type" | "wrap">; header: KeyReleaseHeader} {
  if (args["keyRelease.type"] === AWS_KMS_TYPE) {
    const keyId = args["keyRelease.keyId"];
    if (keyId === undefined) throw new Error(`--keyRelease.keyId is required with --keyRelease.type ${AWS_KMS_TYPE}`);
    return {keyRelease: new AwsKmsWrap(deps.kmsClient), header: newAwsKmsHeader(keyId, args["keyRelease.region"])};
  }
  const kmsArgs = (["keyRelease.keyId", "keyRelease.region"] as const).filter((name) => args[name] !== undefined);
  if (kmsArgs.length > 0) {
    throw new Error(`${kmsArgs.map((n) => `--${n}`).join(", ")} needs --keyRelease.type ${AWS_KMS_TYPE}`);
  }
  return {keyRelease: new PassphraseKeyRelease(), header: PassphraseKeyRelease.newHeader()};
}

/**
 * Returns the generated tokens, for tests. The CLI prints them.
 * `deps`: what a test replaces. The executable passes none.
 */
export const createBundleCreateCommand = (
  deps: BundleCreateDeps = {}
): CliCommand<BundleCreateArgs, Record<never, never>, {signing?: string; admin?: string}> => ({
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
        "--keyRelease.keyId arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab " +
        "--network hoodi --importKeystores ./keystores --importKeystoresPassword ./password.txt",
      description: "A bundle only a signer with access to that KMS key can open",
    },
  ],
  options: bundleCreateOptions,
  handler: async (args) => {
    // Before anything is read, generated or printed: a bad key ARN must not cost a set of tokens
    const {keyRelease, header} = selectWrap(args, deps);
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

    const bundle = await createBundle(payload, keyRelease, header);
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
});

export const bundleCreate = createBundleCreateCommand();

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
