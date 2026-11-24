import {KeyObject, constants, createHash, createPublicKey, publicEncrypt} from "node:crypto";
import {
  AWS_KMS_ENCRYPTION_ALGORITHM,
  AWS_KMS_KEY_BITS,
  AWS_KMS_TYPE,
  WRAPPED_DATA_KEY_BYTES,
  assertAwsKmsHeader,
} from "./awsKms.js";
import {DATA_KEY_BYTES, isObject} from "./envelope.js";
import type {KeyRelease} from "./keyRelease.js";
import {KeyReleaseHeader} from "./types.js";

// Tooling for `bundle create`, on a machine with no network. A bundle's data key is encrypted
// to the public key of the KMS key; only KMS, which keeps the private key, can decrypt it.
// Nothing here calls AWS or needs AWS credentials: the public key arrives in a file, exported
// on a connected machine with `aws kms get-public-key` and carried over.
//
// Encrypting to the wrong public key hands every secret in the bundle to whoever holds the
// matching private key. The file is therefore never used on its own word: its SHA-256
// fingerprint must equal one the operator obtained separately and typed in.

/** The largest file `aws kms get-public-key` could produce is a few kilobytes */
const MAX_PUBLIC_KEY_FILE_BYTES = 64 * 1024;
const PEM_LABEL = "PUBLIC KEY";
const PEM = new RegExp(`^-----BEGIN ${PEM_LABEL}-----\\s+([A-Za-z0-9+/=\\s]+?)\\s*-----END ${PEM_LABEL}-----\\s*$`);
const BASE64_TEXT = /^[A-Za-z0-9+/\s]+={0,2}\s*$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

export interface KmsPublicKey {
  publicKey: KeyObject;
  /**
   * The fingerprint the operator compares: SHA-256 of the key as DER `SubjectPublicKeyInfo`,
   * the bytes `aws kms get-public-key` returns, in lower-case hex.
   */
  sha256: string;
  /** The key ARN the file names, when it is the JSON output of `aws kms get-public-key` */
  keyArn?: string;
}

/**
 * Read the public key of a KMS key from a file. Four forms are accepted, told apart by how the
 * file begins:
 *
 * - the JSON that `aws kms get-public-key` prints. The other fields it carries are checked:
 *   the key must be an RSA-4096 key for encryption that supports RSAES_OAEP_SHA_256;
 * - PEM (`-----BEGIN PUBLIC KEY-----`);
 * - DER, the decoded `PublicKey` field;
 * - the `PublicKey` field alone, base64 text.
 *
 * All four hold the same thing, a DER `SubjectPublicKeyInfo`, and give the same fingerprint.
 */
export function readKmsPublicKey(file: Uint8Array): KmsPublicKey {
  if (file.length === 0 || file.length > MAX_PUBLIC_KEY_FILE_BYTES) {
    throw new Error(`Public key file must be 1 to ${MAX_PUBLIC_KEY_FILE_BYTES} bytes`);
  }
  let der: Buffer;
  let keyArn: string | undefined;
  // DER starts with the SEQUENCE tag, which is not a printable character
  if (file[0] === 0x30) {
    der = Buffer.from(file);
  } else {
    const text = Buffer.from(file).toString("utf8").trim();
    const pem = PEM.exec(text);
    if (text.startsWith("{")) {
      ({der, keyArn} = fromGetPublicKeyOutput(text));
    } else if (pem !== null) {
      der = Buffer.from(pem[1].replace(/\s+/g, ""), "base64");
    } else if (BASE64_TEXT.test(text)) {
      der = Buffer.from(text.replace(/\s+/g, ""), "base64");
    } else {
      throw new Error("Public key file is not the output of aws kms get-public-key, PEM, DER or base64");
    }
  }

  let publicKey: KeyObject;
  try {
    publicKey = createPublicKey({key: der, format: "der", type: "spki"});
  } catch {
    throw new Error("Public key file does not hold a SubjectPublicKeyInfo public key");
  }
  if (publicKey.asymmetricKeyType !== "rsa" || publicKey.asymmetricKeyDetails?.modulusLength !== AWS_KMS_KEY_BITS) {
    throw new Error(`Public key must be RSA-${AWS_KMS_KEY_BITS}: the KMS key spec RSA_${AWS_KMS_KEY_BITS}`);
  }
  // The fingerprint is over the bytes in the file. Refuse a file whose bytes are not exactly
  // the key's one encoding: two files with the same key would otherwise give two fingerprints.
  if (!publicKey.export({type: "spki", format: "der"}).equals(der)) {
    throw new Error("Public key file holds more than, or another encoding of, the SubjectPublicKeyInfo");
  }
  return {publicKey, sha256: createHash("sha256").update(der).digest("hex"), keyArn};
}

/** The JSON output of `aws kms get-public-key`: `PublicKey` is base64 of the DER key */
function fromGetPublicKeyOutput(text: string): {der: Buffer; keyArn?: string} {
  let output: unknown;
  try {
    output = JSON.parse(text);
  } catch {
    throw new Error("Public key file starts like JSON but is not valid JSON");
  }
  if (!isObject(output) || typeof output.PublicKey !== "string" || !BASE64_TEXT.test(output.PublicKey)) {
    throw new Error("Public key file has no base64 PublicKey field: not the output of aws kms get-public-key");
  }
  // What KMS says about the key. A key of another kind could not decrypt what is wrapped here.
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
  return {
    der: Buffer.from(output.PublicKey.replace(/\s+/g, ""), "base64"),
    keyArn: typeof output.KeyId === "string" ? output.KeyId : undefined,
  };
}

/**
 * Wraps a data key to the public key of a KMS key, offline.
 *
 * `expectedSha256` is the fingerprint the operator read on the connected machine and typed in
 * here. It is what ties the file on the removable medium to the KMS key: without it, a swapped
 * file would go unnoticed and the bundles would be readable by someone else.
 */
export class AwsKmsOfflineWrap implements Pick<KeyRelease, "type" | "wrap"> {
  readonly type = AWS_KMS_TYPE;
  /** Fingerprint of the key that is wrapped to */
  readonly sha256: string;
  private readonly publicKey: KeyObject;
  private readonly keyArn?: string;

  constructor(publicKeyFile: Uint8Array, expectedSha256: string) {
    if (!SHA256_HEX.test(expectedSha256)) {
      throw new Error("Public key fingerprint must be 64 lower-case hex digits: the SHA-256 of the DER public key");
    }
    const {publicKey, sha256, keyArn} = readKmsPublicKey(publicKeyFile);
    if (sha256 !== expectedSha256) {
      throw new Error(
        `Public key file has fingerprint ${sha256}, not the expected one. Do not use this file: it is not the key you verified`
      );
    }
    this.publicKey = publicKey;
    this.sha256 = sha256;
    this.keyArn = keyArn;
  }

  /**
   * The output of `aws kms get-public-key` names the key it came from. When the file is in
   * that form, it must be the key the bundle will name: a bundle that names another key than
   * the one it was wrapped to can never be opened.
   */
  assertKey(keyArn: string): void {
    if (this.keyArn !== undefined && this.keyArn !== keyArn) {
      throw new Error(`Public key file is of KMS key ${this.keyArn}, not of ${keyArn}`);
    }
  }

  async wrap(header: KeyReleaseHeader, dataKey: Uint8Array): Promise<Uint8Array> {
    this.assertKey(assertAwsKmsHeader(header).keyArn);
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
