import {randomBytes, scrypt} from "node:crypto";
import {AWS_KMS_TYPE, AwsKmsKeyRelease, AwsKmsNitroKeyRelease} from "./awsKms.js";
import {DATA_KEY_BYTES, NONCE_BYTES, fromBase64, open, seal, toBase64} from "./envelope.js";
import type {BundleContext} from "./index.js";
import {KeyReleaseHeader} from "./types.js";

/** Unwraps a bundle's data key (04) */
export interface KeyRelease {
  type: string;
  /** Evidence formats (05) this release accepts. Empty = no attestation. */
  evidenceFormats: string[];
  /**
   * Whether a bundle this release opens proves who made it.
   *
   * True: wrapping a data key takes a secret (a passphrase), so only its holders can make a
   * bundle. False: wrapping takes nothing secret (a public key), so anyone can make a bundle
   * this release opens, including the untrusted host that names the bundles to load.
   * `loadBundles` then accepts one bundle only (04 "One bundle").
   */
  authenticatesMaker: boolean;
  /** Returns the plaintext data key */
  unwrap(header: KeyReleaseHeader, encryptedDataKey: Uint8Array): Promise<Uint8Array>;
  /** Tooling only (bundle creation), never called by the signer */
  wrap?(header: KeyReleaseHeader, dataKey: Uint8Array): Promise<Uint8Array>;
}

export const PASSPHRASE_ENV = "REMOTE_SIGNER_PASSPHRASE";

const SALT_BYTES = 32;
/** scrypt cost of a new bundle: N = 2^17, r = 8, p = 1 (128 MiB) */
const DEFAULT_LOG_N = 17;
// The header is untrusted: bound the work it can ask for
const MIN_LOG_N = 14;
const MAX_LOG_N = 20;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

export interface PassphraseHeader extends KeyReleaseHeader {
  type: "passphrase";
  kdf: "scrypt";
  /** base64, 32 bytes */
  salt: string;
  logN: number;
  r: number;
  p: number;
}

/**
 * Dev and test release: `scrypt(passphrase)` gives the key that wraps the data key.
 * `encryptedDataKey` = nonce (12) || AES-256-GCM(data key) || tag (16).
 * No TEE guarantee: whoever has the passphrase and the bundle has the keys.
 */
export class PassphraseKeyRelease implements KeyRelease {
  readonly type = "passphrase";
  readonly evidenceFormats: string[] = [];
  /** The wrapping key is derived from the passphrase: without it no bundle can be made */
  readonly authenticatesMaker = true;

  constructor(private readonly getPassphrase: () => string | undefined = () => process.env[PASSPHRASE_ENV]) {}

  static newHeader(logN = DEFAULT_LOG_N): PassphraseHeader {
    return {
      type: "passphrase",
      kdf: "scrypt",
      salt: toBase64(randomBytes(SALT_BYTES)),
      logN,
      r: SCRYPT_R,
      p: SCRYPT_P,
    };
  }

  async unwrap(header: KeyReleaseHeader, encryptedDataKey: Uint8Array): Promise<Uint8Array> {
    const wrappingKey = await this.deriveKey(header);
    try {
      if (encryptedDataKey.length <= NONCE_BYTES) throw new Error("Bundle encryptedDataKey is too short");
      const dataKey = open(
        wrappingKey,
        encryptedDataKey.subarray(0, NONCE_BYTES),
        encryptedDataKey.subarray(NONCE_BYTES)
      );
      if (dataKey.length !== DATA_KEY_BYTES) throw new Error("Bundle data key has the wrong length");
      return dataKey;
    } finally {
      wrappingKey.fill(0);
    }
  }

  async wrap(header: KeyReleaseHeader, dataKey: Uint8Array): Promise<Uint8Array> {
    const wrappingKey = await this.deriveKey(header);
    try {
      const nonce = randomBytes(NONCE_BYTES);
      return Buffer.concat([nonce, seal(wrappingKey, nonce, dataKey)]);
    } finally {
      wrappingKey.fill(0);
    }
  }

  private async deriveKey(header: KeyReleaseHeader): Promise<Uint8Array> {
    const {salt, logN} = assertPassphraseHeader(header);
    const passphrase = this.getPassphrase();
    if (passphrase === undefined || passphrase === "") {
      throw new Error(`Bundle passphrase is not set (environment variable ${PASSPHRASE_ENV})`);
    }
    const N = 2 ** logN;
    return new Promise((resolve, reject) => {
      scrypt(
        passphrase.normalize("NFKC"),
        salt,
        DATA_KEY_BYTES,
        // scrypt needs 128 * N * r bytes; Node's default limit is 32 MiB
        {N, r: SCRYPT_R, p: SCRYPT_P, maxmem: 128 * N * SCRYPT_R + 1024 * 1024},
        (err, key) => (err ? reject(err) : resolve(new Uint8Array(key)))
      );
    });
  }
}

function assertPassphraseHeader(header: KeyReleaseHeader): {salt: Uint8Array; logN: number} {
  if (header.type !== "passphrase") throw new Error(`Bundle keyRelease type is not passphrase: ${header.type}`);
  if (header.kdf !== "scrypt") throw new Error(`Unsupported bundle passphrase kdf: ${String(header.kdf)}`);
  const logN = header.logN;
  if (typeof logN !== "number" || !Number.isInteger(logN) || logN < MIN_LOG_N || logN > MAX_LOG_N) {
    throw new Error(`Bundle passphrase logN must be an integer in ${MIN_LOG_N}..${MAX_LOG_N}`);
  }
  if (header.r !== SCRYPT_R || header.p !== SCRYPT_P) {
    throw new Error(`Bundle passphrase scrypt parameters must be r=${SCRYPT_R}, p=${SCRYPT_P}`);
  }
  const salt = fromBase64(header.salt, "keyRelease.salt");
  if (salt.length !== SALT_BYTES) throw new Error(`Bundle passphrase salt must be ${SALT_BYTES} bytes`);
  return {salt, logN};
}

/**
 * Pick the release for a bundle header type on a platform (04, "Key release" table).
 * Any combination not listed there refuses to start.
 *
 * The choice follows from what the platform is, not from what it is called: whether its host
 * is trusted, and, for a release that needs attestation, the format of the evidence it gives.
 * `tee` is only used to word the refusal.
 */
export function selectKeyRelease(
  headerType: string,
  tee: string,
  hostTrusted: boolean,
  context: BundleContext = {}
): KeyRelease {
  // The passphrase comes from the environment, which in a TEE is the launcher's to set
  if (headerType === "passphrase" && hostTrusted) return new PassphraseKeyRelease();
  if (headerType === AWS_KMS_TYPE) {
    const {platform, credentials, ca} = context;
    if (platform === undefined || credentials === undefined) {
      throw new Error(
        `Bundle key release ${AWS_KMS_TYPE} needs AWS credentials. With --tee none: the environment variables ` +
          "AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, and AWS_SESSION_TOKEN for temporary ones. " +
          "In a TEE: the forwarder sends the instance role's (--nitro.credentials imds)"
      );
    }
    // A trusted host may hold the data key in the clear. Anywhere else it must arrive encrypted
    // to a key the TEE alone holds: that release checks the platform's evidence format itself
    // and refuses, before it contacts KMS, a platform whose attestation KMS cannot verify.
    return hostTrusted
      ? new AwsKmsKeyRelease({platform, credentials, ca})
      : new AwsKmsNitroKeyRelease({platform, credentials, ca});
  }
  throw new Error(`Bundle key release ${headerType} is not available with --tee ${tee}`);
}
