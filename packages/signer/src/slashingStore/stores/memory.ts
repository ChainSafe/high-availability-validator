import {ISlashingStore, StoreRead, Version} from "../interface.js";

export interface MemorySlashingStoreOptions {
  /** Source of `serverTimeMs`. Default: local clock (`Date.now`), as the spec allows for `memory` (tests only). */
  nowMs?: () => number;
}

/**
 * In-memory `ISlashingStore` (03 `memory` backend). Tests only.
 * Values are copied on `put` and `get`.
 */
export class MemorySlashingStore implements ISlashingStore {
  private readonly records = new Map<string, {value: Uint8Array; version: Version}>();
  private readonly nowMs: () => number;
  private versionCounter = 0;

  constructor(opts: MemorySlashingStoreOptions = {}) {
    this.nowMs = opts.nowMs ?? Date.now;
  }

  async get(key: string): Promise<StoreRead> {
    const record = this.records.get(key);
    return {
      record: record === undefined ? null : {value: record.value.slice(), version: record.version},
      serverTimeMs: this.nowMs(),
    };
  }

  async put(key: string, value: Uint8Array, expected: Version | null): Promise<Version | null> {
    const current = this.records.get(key);
    if (expected === null ? current !== undefined : current?.version !== expected) {
      return null;
    }
    const version = String(++this.versionCounter);
    this.records.set(key, {value: value.slice(), version});
    return version;
  }

  /** Test helper: keys currently stored */
  keys(): string[] {
    return Array.from(this.records.keys());
  }
}
