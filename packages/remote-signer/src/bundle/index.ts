import {randomBytes} from "node:crypto";
import {TeePlatform} from "../platform/interface.js";
import {AwsCredentials} from "./awsKms.js";
import {DATA_KEY_BYTES, ParsedBundle, encryptBundle, open, parseBundleFile} from "./envelope.js";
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
export {AwsKmsOfflineWrap, readKmsPublicKey} from "./awsKmsOffline.js";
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

/**
 * Boot step 2 (06): fetch every bundle, check that they may be loaded together, then unwrap,
 * decrypt and merge them.
 *
 * Which bundles are loaded is decided outside the TEE, by the launch configuration, and the
 * payloads are merged. A bundle from someone else among the operator's could therefore supply
 * a setting the operator's bundles leave out, such as the API tokens or the store. Where the
 * key release does not prove who made a bundle, that is ruled out by allowing only one.
 */
export async function loadBundles(opts: LoadBundlesOptions): Promise<SignerConfig> {
  if (opts.uris.length === 0) throw new Error("At least one bundle is required");
  const context = opts.context ?? {};
  const select = opts.keyRelease ?? ((type, tee, ctx) => selectKeyRelease(type, tee, opts.hostTrusted, ctx));

  // Every bundle is read and its key release chosen before any key is asked for: the check
  // below needs them all, and must come before the first call to a key service
  const bundles: {uri: string; bundle: ParsedBundle; keyRelease: KeyRelease}[] = [];
  for (const uri of opts.uris) {
    await inBundle(uri, async () => {
      const bytes = await (opts.secretSource ?? selectSecretSource)(uri, context).fetch(uri);
      const bundle = parseBundleFile(bytes);
      bundles.push({uri, bundle, keyRelease: select(bundle.keyRelease.type, opts.tee, context)});
    });
  }
  assertMakerKnown(bundles);

  const payloads: BundlePayload[] = [];
  for (const {uri, bundle, keyRelease} of bundles) {
    payloads.push(
      await inBundle(uri, async () => {
        const dataKey = await keyRelease.unwrap(bundle.keyRelease, bundle.encryptedDataKey);
        try {
          return decryptPayload(bundle, dataKey);
        } finally {
          dataKey.fill(0);
        }
      })
    );
  }
  return mergePayloads(payloads);
}

/**
 * A key release that does not authenticate the maker (`KeyRelease.authenticatesMaker`) opens a
 * bundle from anyone: for `aws-kms`, anyone who holds the KMS key's public key, which is not a
 * secret. The host that names the bundles is not trusted, so with two such bundles there is
 * no telling the operator's from one the host added. One bundle alone is safe: it is either
 * the operator's, complete, or somebody else's, with none of the operator's secrets in it.
 */
function assertMakerKnown(bundles: {uri: string; keyRelease: KeyRelease}[]): void {
  if (bundles.length < 2) return;
  const open = bundles.find(({keyRelease}) => !keyRelease.authenticatesMaker);
  if (open === undefined) return;
  throw new Error(
    `Bundle ${open.uri}: key release ${open.keyRelease.type} allows one bundle per start, and ${bundles.length} were given. ` +
      "Anyone who holds the public key can make a bundle it opens, so a second bundle cannot be told from one " +
      "the untrusted host added. Put everything in one bundle"
  );
}

/** Runs one step of loading a bundle and names the bundle in its error */
async function inBundle<T>(uri: string, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (e) {
    throw new Error(`Bundle ${uri}: ${(e as Error).message}`, {cause: e});
  }
}

function decryptPayload(bundle: ParsedBundle, dataKey: Uint8Array): BundlePayload {
  let plaintext: Uint8Array | undefined;
  try {
    plaintext = open(dataKey, bundle.nonce, bundle.ciphertext);
    return parsePayload(plaintext);
  } finally {
    // The parsed strings stay on the JS heap until collected; the buffer can be cleared now (04)
    plaintext?.fill(0);
  }
}

/** Open one bundle on its own. Boot uses `loadBundles`, which also decides whether bundles may be combined. */
export async function decryptBundle(
  bytes: Uint8Array,
  getKeyRelease: (headerType: string) => KeyRelease
): Promise<BundlePayload> {
  const bundle = parseBundleFile(bytes);
  const dataKey = await getKeyRelease(bundle.keyRelease.type).unwrap(bundle.keyRelease, bundle.encryptedDataKey);
  try {
    return decryptPayload(bundle, dataKey);
  } finally {
    dataKey.fill(0);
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
