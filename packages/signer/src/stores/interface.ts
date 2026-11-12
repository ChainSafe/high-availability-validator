/** Opaque backend version token (S3 ETag, DynamoDB version attr, SQL version column) */
export type Version = string;

export interface StoreRecord {
  value: Uint8Array;
  version: Version;
}

export interface StoreRead {
  /** null if key is absent */
  record: StoreRecord | null;
  /** Backend server time, unix ms */
  serverTimeMs: number;
}

/**
 * Authoritative slashing protection store (03). Dumb versioned key-value with compare-and-swap.
 * Construction, connection, credentials and shutdown belong to the application.
 */
export interface SlashingStore {
  /** Strongly consistent read */
  get(key: string): Promise<StoreRead>;
  /**
   * Atomic conditional write.
   * expected = null    → write only if key is absent
   * expected = Version → write only if current version equals expected
   * Returns new version, or null on condition failure. Throws on any other error.
   */
  put(key: string, value: Uint8Array, expected: Version | null): Promise<Version | null>;
}

/** Append-only signing history store (03c). Never read when deciding to sign. */
export interface HistoryStore {
  /** Create-only. Throws if the name exists. */
  append(name: string, value: Uint8Array): Promise<void>;
  /** Names in ascending order */
  list(): AsyncIterable<string>;
  read(name: string): Promise<Uint8Array>;
  remove(name: string): Promise<void>;
}
