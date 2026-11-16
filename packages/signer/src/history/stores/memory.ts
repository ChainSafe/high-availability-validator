import {Epoch} from "@lodestar/types";
import {IHistoryStore} from "../interface.js";
import {parseSegmentName, segmentName} from "../segment.js";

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
