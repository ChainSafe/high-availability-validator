import {randomBytes} from "node:crypto";
import {DATA_KEY_BYTES, encryptBundle, open, parseBundleFile} from "./envelope.js";
import {KeyRelease, selectKeyRelease} from "./keyRelease.js";
import {mergePayloads, parsePayload, validatePayload} from "./payload.js";
import {SecretSource, selectSecretSource} from "./secretSource.js";
import {BundleFile, BundlePayload, KeyReleaseHeader, SignerConfig} from "./types.js";

export {type AwsKmsHeader, AwsKmsKeyRelease, OfflineAwsKmsKeyRelease} from "./awsKeyRelease.js";
export {AwsSecretsManagerSource, AwsSsmSecretSource} from "./awsSecretSource.js";
export {parseBundleFile} from "./envelope.js";
export {type KeyRelease, PASSPHRASE_ENV, PassphraseKeyRelease, selectKeyRelease} from "./keyRelease.js";
export {mergePayloads, validatePayload} from "./payload.js";
export {FileSecretSource, type SecretSource} from "./secretSource.js";
export * from "./types.js";

export interface LoadBundlesOptions {
  uris: string[];
  tee: string;
  /** Test seams. Default: by URI scheme, and by header type + `tee` (04). */
  secretSource?: (uri: string) => SecretSource;
  keyRelease?: (headerType: string, tee: string) => KeyRelease;
}

/** Boot step 2 (06): fetch, unwrap, decrypt and merge every bundle */
export async function loadBundles(opts: LoadBundlesOptions): Promise<SignerConfig> {
  if (opts.uris.length === 0) throw new Error("At least one bundle is required");
  const payloads: BundlePayload[] = [];
  for (const [index, uri] of opts.uris.entries()) {
    try {
      const bytes = await (opts.secretSource ?? selectSecretSource)(uri).fetch(uri);
      payloads.push(await decryptBundle(bytes, (type) => (opts.keyRelease ?? selectKeyRelease)(type, opts.tee)));
    } catch (e) {
      // Invalid cloud URIs may contain accidentally supplied credentials or query values.
      const label = uri.startsWith("ssm://") || uri.startsWith("awssm://") ? `AWS source ${index + 1}` : uri;
      throw new Error(`Bundle ${label}: ${(e as Error).message}`, {cause: e});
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
  keyRelease: KeyRelease,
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
