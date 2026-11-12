export enum SignerErrorCode {
  /** Invalid data, fork info or signing root mismatch, slot guard */
  BAD_REQUEST = "BAD_REQUEST",
  KEY_NOT_FOUND = "KEY_NOT_FOUND",
  SLASHING_REFUSED = "SLASHING_REFUSED",
  STORE_UNAVAILABLE = "STORE_UNAVAILABLE",
  INTERNAL = "INTERNAL",
}

/**
 * The only error type rejected by `Signer` methods.
 * Messages never contain secret keys.
 */
export class SignerError extends Error {
  readonly code: SignerErrorCode;

  constructor(code: SignerErrorCode, message: string, options?: {cause?: unknown}) {
    super(message, options);
    this.name = "SignerError";
    this.code = code;
  }
}

export function isSignerError(e: unknown): e is SignerError {
  return e instanceof SignerError;
}
