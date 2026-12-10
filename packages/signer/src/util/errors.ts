export enum SignerErrorCode {
  /** Invalid data, fork info or signing root mismatch, slot guard */
  BAD_REQUEST = "BAD_REQUEST",
  KEY_NOT_FOUND = "KEY_NOT_FOUND",
  SIGNING_REFUSED = "SIGNING_REFUSED",
  EARLY_SIGNING_ATTEMPT = "EARLY_SIGNING_ATTEMPT",
  BOOT_FLOOR_REFUSED = "BOOT_FLOOR_REFUSED",
  STORE_UNAVAILABLE = "STORE_UNAVAILABLE",
  STORE_CORRUPTED = "STORE_CORRUPTED",
  TIME_UNAVAILABLE = "TIME_UNAVAILABLE",
  INTERNAL = "INTERNAL",
}

export type SignerErrorMetaData = Record<string, string | number | null>;
export type SignerErrorType = {code: SignerErrorCode};

/**
 * The only error type rejected by `Signer` methods
 * Messages and metadata never contain secret keys
 */
export class SignerError<T extends SignerErrorType = SignerErrorType> extends Error {
  readonly type: T;

  constructor(type: T, message?: string, options?: {cause?: unknown}) {
    super(message || type.code, options);
    this.name = new.target.name;
    this.type = type;
  }

  get code(): SignerErrorCode {
    return this.type.code;
  }

  getMetadata(): SignerErrorMetaData {
    return this.type;
  }
}

export function asError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e));
}

export function isSignerError(e: unknown): e is SignerError {
  return e instanceof SignerError;
}

export type TimeoutErrorType = {code: SignerErrorCode.STORE_UNAVAILABLE; timeoutMs: number};

/** A store call did not settle within its timeout (03: every store timeout is `STORE_UNAVAILABLE`) */
export class TimeoutError extends SignerError<TimeoutErrorType> {
  constructor(timeoutMs: number) {
    super({code: SignerErrorCode.STORE_UNAVAILABLE, timeoutMs}, `Timed out after ${timeoutMs} ms`);
  }
}

export type RecordDecodeErrorType = {code: SignerErrorCode.STORE_CORRUPTED; reason: string};

/** A stored record that fails to parse or violates its invariants (03: `STORE_CORRUPTED`) */
export class RecordDecodeError extends SignerError<RecordDecodeErrorType> {
  constructor(reason: string) {
    super({code: SignerErrorCode.STORE_CORRUPTED, reason}, reason);
  }
}
