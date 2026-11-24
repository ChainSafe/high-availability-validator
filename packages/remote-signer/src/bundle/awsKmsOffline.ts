import {KeyObject, constants, createPublicKey, publicEncrypt} from "node:crypto";
import {
  AWS_KMS_ENCRYPTION_ALGORITHM,
  AWS_KMS_KEY_BITS,
  AWS_KMS_TYPE,
  AwsKmsHeader,
  WRAPPED_DATA_KEY_BYTES,
  assertAwsKmsHeader,
  newAwsKmsHeader,
} from "./awsKms.js";
import {DATA_KEY_BYTES, isObject} from "./envelope.js";
import type {KeyRelease} from "./keyRelease.js";
import {KeyReleaseHeader} from "./types.js";

// Tooling for `bundle create`, which can run on a machine with no network. A bundle's data key
// is encrypted to the public key of the KMS key; only KMS, which keeps the private key, can
// decrypt it. Nothing here calls AWS or needs AWS credentials: the public key arrives in the
// file that `aws kms get-public-key` printed on a connected machine.
//
// The file is used as it is. Whoever can replace it on its way here can have the bundle
// encrypted to a key of their own: carrying it safely is the operator's part.

/** `aws kms get-public-key` prints a few kilobytes */
const MAX_PUBLIC_KEY_FILE_BYTES = 64 * 1024;
const BASE64_TEXT = /^[A-Za-z0-9+/\s]+={0,2}\s*$/;

export interface KmsPublicKey {
  publicKey: KeyObject;
  /** The key ARN the file names: the key that can decrypt what is wrapped to `publicKey` */
  keyArn: string;
}

/**
 * Read the JSON that `aws kms get-public-key` prints. It names the KMS key (`KeyId`, the key
 * ARN) and holds its public key (`PublicKey`, base64 of a DER `SubjectPublicKeyInfo`). The
 * other fields say what kind of key it is: it must be an RSA-4096 key for encryption that
 * supports RSAES_OAEP_SHA_256, or KMS could not decrypt what is wrapped here.
 */
export function readKmsPublicKey(file: Uint8Array): KmsPublicKey {
  if (file.length === 0 || file.length > MAX_PUBLIC_KEY_FILE_BYTES) {
    throw new Error(`Public key file must be 1 to ${MAX_PUBLIC_KEY_FILE_BYTES} bytes`);
  }
  let output: unknown;
  try {
    output = JSON.parse(Buffer.from(file).toString("utf8"));
  } catch {
    throw new Error("Public key file is not JSON: it must be the output of aws kms get-public-key");
  }
  if (!isObject(output) || typeof output.PublicKey !== "string" || !BASE64_TEXT.test(output.PublicKey)) {
    throw new Error("Public key file has no base64 PublicKey field: not the output of aws kms get-public-key");
  }
  if (typeof output.KeyId !== "string") {
    throw new Error("Public key file has no KeyId field: not the output of aws kms get-public-key");
  }
  const keySpec = output.KeySpec ?? output.CustomerMasterKeySpec;
  if (keySpec !== undefined && keySpec !== `RSA_${AWS_KMS_KEY_BITS}`) {
    throw new Error(`KMS key spec must be RSA_${AWS_KMS_KEY_BITS}, the public key file says ${String(keySpec)}`);
  }
  if (output.KeyUsage !== undefined && output.KeyUsage !== "ENCRYPT_DECRYPT") {
    throw new Error(`KMS key usage must be ENCRYPT_DECRYPT, the public key file says ${String(output.KeyUsage)}`);
  }
  const algorithms = output.EncryptionAlgorithms;
  if (algorithms !== undefined && !(Array.isArray(algorithms) && algorithms.includes(AWS_KMS_ENCRYPTION_ALGORITHM))) {
    throw new Error(`KMS key must support ${AWS_KMS_ENCRYPTION_ALGORITHM}, the public key file does not list it`);
  }

  let publicKey: KeyObject;
  try {
    const der = Buffer.from(output.PublicKey.replace(/\s+/g, ""), "base64");
    publicKey = createPublicKey({key: der, format: "der", type: "spki"});
  } catch {
    throw new Error("Public key file: PublicKey is not a SubjectPublicKeyInfo public key");
  }
  if (publicKey.asymmetricKeyType !== "rsa" || publicKey.asymmetricKeyDetails?.modulusLength !== AWS_KMS_KEY_BITS) {
    throw new Error(`Public key must be RSA-${AWS_KMS_KEY_BITS}: the KMS key spec RSA_${AWS_KMS_KEY_BITS}`);
  }
  return {publicKey, keyArn: output.KeyId};
}

/** Wraps a data key to the public key of a KMS key, offline */
export class AwsKmsOfflineWrap implements Pick<KeyRelease, "type" | "wrap"> {
  readonly type = AWS_KMS_TYPE;
  /** Header of a bundle wrapped here: it names the KMS key the public key file came from */
  readonly header: AwsKmsHeader;
  private readonly publicKey: KeyObject;

  /** `publicKeyFile`: the output of `aws kms get-public-key` */
  constructor(publicKeyFile: Uint8Array) {
    const {publicKey, keyArn} = readKmsPublicKey(publicKeyFile);
    this.publicKey = publicKey;
    // Refuses a KeyId that is not a key ARN
    this.header = newAwsKmsHeader(keyArn);
  }

  async wrap(header: KeyReleaseHeader, dataKey: Uint8Array): Promise<Uint8Array> {
    // A bundle that names another key than the one it was wrapped to can never be opened
    const {keyArn} = assertAwsKmsHeader(header);
    if (keyArn !== this.header.keyArn) {
      throw new Error(`Public key file is of KMS key ${this.header.keyArn}, not of ${keyArn}`);
    }
    if (dataKey.length !== DATA_KEY_BYTES) throw new Error("Bundle data key has the wrong length");
    // RSAES_OAEP_SHA_256 as KMS defines it: SHA-256 as the hash and in MGF1, empty label.
    // `oaepHash` sets the hash; OpenSSL then uses the same one inside MGF1.
    const wrapped = publicEncrypt(
      {key: this.publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256"},
      dataKey
    );
    if (wrapped.length !== WRAPPED_DATA_KEY_BYTES) throw new Error("Wrapped data key has the wrong length");
    return wrapped;
  }
}
