import {randomBytes} from "node:crypto";
import {TeePlatform} from "../platform/interface.js";
import {AwsCredentials} from "./awsKms.js";
import {DATA_KEY_BYTES, encryptBundle, open, parseBundleFile} from "./envelope.js";
import {KeyRelease, selectKeyRelease} from "./keyRelease.js";
import {mergePayloads, parsePayload, validatePayload} from "./payload.js";
import {SecretSource, selectSecretSource} from "./secretSource.js";
import {BundleFile, BundlePayload, KeyReleaseHeader, SignerConfig} from "./types.js";

export {
  AWS_KMS_TYPE,
  type AwsCredentials,
  type AwsKmsHeader,
  AwsKmsKeyRelease,
  AwsKmsNitroKeyRelease,
  assertAwsKmsHeader,
  awsCredentialsFromEnv,
  newAwsKmsHeader,
} from "./awsKms.js";
export {AwsKmsWrap} from "./awsKmsWrap.js";
export {parseBundleFile} from "./envelope.js";
export {type KeyRelease, PASSPHRASE_ENV, PassphraseKeyRelease, selectKeyRelease} from "./keyRelease.js";
export {mergePayloads, validatePayload} from "./payload.js";
export {FileSecretSource, type SecretSource} from "./secretSource.js";
export * from "./types.js";

/** What a key release or a secret source needs to reach its service from inside a TEE */
export interface BundleContext {
  /** All network I/O goes through it (05) */
  platform?: TeePlatform;
  /**
   * Cloud API credentials: from the launch config in a TEE (05a), from the environment on a
   * trusted host. Never store credentials.
   */
  credentials?: AwsCredentials;
  /**
   * PEM root certificates the cloud API endpoints must chain to. Default: the roots built into
   * Node.js. Never from the launch config: whoever chooses the roots chooses who is believed.
   */
  ca?: string | string[];
}

export interface LoadBundlesOptions {
  uris: string[];
  tee: string;
  /** `TeePlatform.hostTrusted` of the platform the bundles are opened on */
  hostTrusted: boolean;
  context?: BundleContext;
  /** Test seams. Default: by URI scheme, and by header type + platform (04). */
  secretSource?: (uri: string, context: BundleContext) => SecretSource;
  keyRelease?: (headerType: string, tee: string, context: BundleContext) => KeyRelease;
}

/** Boot step 2 (06): fetch, unwrap, decrypt and merge every bundle */
export async function loadBundles(opts: LoadBundlesOptions): Promise<SignerConfig> {
  if (opts.uris.length === 0) throw new Error("At least one bundle is required");
  const payloads: BundlePayload[] = [];
  const context = opts.context ?? {};
  for (const uri of opts.uris) {
    try {
      const bytes = await (opts.secretSource ?? selectSecretSource)(uri, context).fetch(uri);
      const keyRelease = opts.keyRelease ?? ((type, tee, ctx) => selectKeyRelease(type, tee, opts.hostTrusted, ctx));
      payloads.push(await decryptBundle(bytes, (type) => keyRelease(type, opts.tee, context)));
    } catch (e) {
      throw new Error(`Bundle ${uri}: ${(e as Error).message}`, {cause: e});
    }
  }
  return mergePayloads(payloads);
}

export async function decryptBundle(
  bytes: Uint8Array,
  getKeyRelease: (headerType: string) => KeyRelease
): Promise<BundlePayload> {
  const bundle = parseBundleFile(bytes);
  const dataKey = await getKeyRelease(bundle.keyRelease.type).unwrap(bundle.keyRelease, bundle.encryptedDataKey);
  let plaintext: Uint8Array | undefined;
  try {
    plaintext = open(dataKey, bundle.nonce, bundle.ciphertext);
    return parsePayload(plaintext);
  } finally {
    // The parsed strings stay on the JS heap until collected; the buffers can be cleared now (04)
    dataKey.fill(0);
    plaintext?.fill(0);
  }
}

/** Tooling (`bundle create`): encrypt `payload` under a new data key wrapped by `keyRelease` */
export async function createBundle(
  payload: BundlePayload,
  keyRelease: Pick<KeyRelease, "type" | "wrap">,
  header: KeyReleaseHeader
): Promise<BundleFile> {
  if (keyRelease.wrap === undefined) throw new Error(`Key release ${keyRelease.type} cannot create bundles`);
  // Never write a bundle the signer would refuse to load
  const plaintext = new TextEncoder().encode(JSON.stringify(validatePayload(payload)));
  const dataKey = randomBytes(DATA_KEY_BYTES);
  try {
    return encryptBundle(header, await keyRelease.wrap(header, dataKey), dataKey, plaintext);
  } finally {
    dataKey.fill(0);
    plaintext.fill(0);
  }
}
