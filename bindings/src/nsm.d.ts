/** False where there is no Nitro Secure Module driver (anything but Linux). */
export declare const supported: boolean;

export interface AttestOptions {
  /** Copied into the document's `user_data`. */
  userData?: Uint8Array | null;
  /** Copied into the document's `nonce`. */
  nonce?: Uint8Array | null;
  /** Copied into the document's `public_key`. AWS KMS expects a DER-encoded RSA public key. */
  publicKey?: Uint8Array | null;
}

/**
 * Requests a signed attestation document from `/dev/nsm`.
 *
 * Resolves with the document: CBOR-encoded COSE_Sign1 bytes, unverified and unparsed.
 *
 * Throws `InputTooLarge` when the fields cannot fit one request (4096 bytes encoded).
 * Rejects with an `Error` whose message names the failure: `Unsupported`, `DeviceNotFound`
 * (not inside an enclave), `PermissionDenied`, `DeviceFailed`, `MalformedResponse`, or a
 * module error such as `NsmInvalidArgument` or `NsmInputTooLarge`.
 */
export declare function attest(opts?: AttestOptions): Promise<Uint8Array>;
