import {Epoch} from "@lodestar/types";
import {parseSegmentName, segmentName} from "../history/segment.js";
import {IHistoryStore, ISlashingStore, StoreRead, Version} from "./interface.js";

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

/** In-memory `IHistoryStore` (03c `memory` backend). Tests only. */
export class MemoryHistoryStore implements IHistoryStore {
  private readonly items: Map<string, Uint8Array>;

  /** `initial`: items already in the store, by name */
  constructor(initial: Iterable<[string, Uint8Array]> = []) {
    this.items = new Map(initial);
  }

  async append(epoch: Epoch, instanceId: string, value: Uint8Array): Promise<string> {
    let seq = 0;
    for (const existing of this.items.keys()) {
      const parsed = parseSegmentName(existing);
      if (parsed !== null && parsed.epoch === epoch && parsed.instanceId === instanceId) {
        seq = Math.max(seq, parsed.seq + 1);
      }
    }
    const name = segmentName(epoch, instanceId, seq);
    if (this.items.has(name)) {
      throw new Error(`History item already exists: ${name}`);
    }
    this.items.set(name, value.slice());
    return name;
  }

  async *list(): AsyncIterable<string> {
    const names = Array.from(this.items.keys()).sort();
    for (const name of names) {
      yield name;
    }
  }

  async read(name: string): Promise<Uint8Array> {
    const value = this.items.get(name);
    if (value === undefined) {
      throw new Error(`History item not found: ${name}`);
    }
    return value.slice();
  }

  async remove(name: string): Promise<void> {
    this.items.delete(name);
  }
}
