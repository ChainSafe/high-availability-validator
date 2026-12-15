import type {EvidenceFormat} from "../capabilities/attestation.js";

/**
 * One key held by a release service, usable only with evidence. It unwraps a small data key;
 * the secret itself is decrypted locally. That fits every service, including the ones that
 * hand a key over instead of decrypting.
 */
export interface PlatformKey {
  /** KMS key ARN, vault key URL, broker key id. */
  ref: string;
  /** `context` is authenticated, not secret. Returns the plaintext data key. */
  unwrap(wrapped: Uint8Array, context: Uint8Array): Promise<Uint8Array>;
}

/**
 * A release service. One implementation per service, not per platform: evidence and key release
 * are separate axes. A platform is composed with one; cloud credentials live inside it.
 */
export interface PlatformKeyService {
  name: string;
  /** Evidence formats it can consume. Checked against `attestation.formats` at construction. */
  accepts: readonly EvidenceFormat[];
  get(ref: string): PlatformKey;
}

export type PlatformKeyServiceName = "aws-kms" | "azure-skr" | "gcp-kms" | "broker" | "passphrase";
