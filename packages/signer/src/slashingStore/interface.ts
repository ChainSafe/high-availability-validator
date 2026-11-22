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
 * Authoritative slashing protection store. Versioned key-value with compare-and-swap.
 */
export interface ISlashingStore {
  /** Strongly consistent read. Returned records must survive the configured failover policy, even
   * if their original writer never received acknowledgment: identical retries can sign from a read. */
  get(key: string): Promise<StoreRead>;
  /**
   * Atomic conditional write.
   * expected = null    → write only if key is absent
   * expected = Version → write only if current version equals expected
   * Returns new version, or null on condition failure. Throws on any other error.
   */
  put(key: string, value: Uint8Array, expected: Version | null): Promise<Version | null>;
}
