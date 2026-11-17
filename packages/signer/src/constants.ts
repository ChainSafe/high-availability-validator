/** Length of a root, a signing root and a domain, in bytes */
export const ROOT_BYTES = 32;
/** Length of a fork version, in bytes */
export const FORK_VERSION_BYTES = 4;
export const ZERO_HASH = new Uint8Array(ROOT_BYTES);
export const MS_PER_DAY = 86_400_000;

/** Store key of the record that binds a store to one network (03) */
export const META_KEY = "meta";
/** Max block entries kept per key (03) */
export const BLOCK_WINDOW = 8;
/** Max attestation entries kept per key (03) */
export const ATTESTATION_WINDOW = 64;
/** Accepted clock skew for the time bound and the "not future" slot guard (03, 02) */
export const FUTURE_TOLERANCE_MS = 2000;
/** Max age of a store time sample before slot guards refresh it by reading `meta` (02) */
export const TIME_SAMPLE_MAX_AGE_MS = 60_000;
/** Default timeout per store call (02) */
export const DEFAULT_STORE_TIMEOUT_MS = 2000;
/** Max attempts of the sign-path compare-and-swap loop (03) */
export const MAX_CAS_ATTEMPTS = 3;

/** History flush period (03c) */
export const HISTORY_FLUSH_INTERVAL_MS = 12_000;
/** Max buffered history entries; oldest dropped above this (03c) */
export const HISTORY_BUFFER_MAX = 100_000;
/** History retention prune period (03c) */
export const HISTORY_PRUNE_INTERVAL_MS = 3_600_000;
/** Timeout of the final history flush on `close()` (03c) */
export const HISTORY_CLOSE_FLUSH_TIMEOUT_MS = 5000;

/** Every history segment name starts with this (03c) */
export const HISTORY_PREFIX = "history/";
/** EIP-3076 interchange format version of a history segment */
export const INTERCHANGE_FORMAT_VERSION = "5";
/** Random bytes in a signer instance id; the id is their lowercase hex (03c) */
export const INSTANCE_ID_BYTES = 8;
/** Digits of the zero-padded epoch in a segment name */
export const EPOCH_DIGITS = 10;
/** Digits of the zero-padded `seq` in a segment name. `seq` restarts at 0 in every epoch, so it stays small. */
export const SEQ_DIGITS = 4;
