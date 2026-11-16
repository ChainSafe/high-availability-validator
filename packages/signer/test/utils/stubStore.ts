import {ISlashingStore, StoreRead, Version} from "../../src/slashingStore/interface.js";
import {MemorySlashingStore} from "../../src/slashingStore/stores/memory.js";

export type GetHook = (key: string, next: () => Promise<StoreRead>) => Promise<StoreRead>;
export type PutHook = (
  key: string,
  value: Uint8Array,
  expected: Version | null,
  next: () => Promise<Version | null>
) => Promise<Version | null>;

/**
 * `ISlashingStore` backed by a `MemorySlashingStore`, with optional hooks to inject failures,
 * delays and races. Records every call.
 */
export class StubSlashingStore implements ISlashingStore {
  readonly calls: {op: "get" | "put"; key: string}[] = [];
  getHook: GetHook | null = null;
  putHook: PutHook | null = null;

  constructor(readonly inner: ISlashingStore = new MemorySlashingStore()) {}

  get(key: string): Promise<StoreRead> {
    this.calls.push({op: "get", key});
    const next = (): Promise<StoreRead> => this.inner.get(key);
    return this.getHook ? this.getHook(key, next) : next();
  }

  put(key: string, value: Uint8Array, expected: Version | null): Promise<Version | null> {
    this.calls.push({op: "put", key});
    const next = (): Promise<Version | null> => this.inner.put(key, value, expected);
    return this.putHook ? this.putHook(key, value, expected, next) : next();
  }

  count(op: "get" | "put"): number {
    return this.calls.filter((c) => c.op === op).length;
  }
}
