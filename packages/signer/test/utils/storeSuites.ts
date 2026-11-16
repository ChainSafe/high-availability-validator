import {describe, expect, it} from "vitest";
import {IHistoryStore} from "../../src/historyStore/interface.js";
import {segmentName} from "../../src/historyStore/segment.js";
import {ISlashingStore} from "../../src/slashingStore/interface.js";
import {fromUtf8, utf8} from "./roots.js";

const A = "aaaaaaaaaaaaaaaa";
const B = "bbbbbbbbbbbbbbbb";

export interface SlashingSuiteOptions {
  /** false for backends that accept any string as a key (memory) */
  validatesKeys?: boolean;
}

/** Behaviour every `ISlashingStore` backend must have (03 "Backend interface") */
export function describeSlashingStore(
  name: string,
  makeStore: () => Promise<ISlashingStore> | ISlashingStore,
  opts: SlashingSuiteOptions = {}
): void {
  describe(`${name}: ISlashingStore contract`, () => {
    it("get of an absent key gives no record and a server time", async () => {
      const store = await makeStore();
      const read = await store.get("block/0xaa");
      expect(read.record).toBeNull();
      expect(Number.isFinite(read.serverTimeMs)).toBe(true);
    });

    it("create with expected = null, then read back value and version", async () => {
      const store = await makeStore();
      const version = await store.put("block/0xaa", utf8("one"), null);
      expect(typeof version).toBe("string");
      const read = await store.get("block/0xaa");
      expect(fromUtf8(read.record?.value ?? new Uint8Array())).toBe("one");
      expect(read.record?.version).toBe(version);
      expect(read.record?.value).toBeInstanceOf(Uint8Array);
    });

    it("create fails with null when the key exists and leaves it unchanged", async () => {
      const store = await makeStore();
      await store.put("meta", utf8("one"), null);
      expect(await store.put("meta", utf8("two"), null)).toBeNull();
      expect(fromUtf8((await store.get("meta")).record?.value ?? new Uint8Array())).toBe("one");
    });

    it("replace with the current version succeeds and gives a new version", async () => {
      const store = await makeStore();
      const v1 = await store.put("attestation/0xaa", utf8("one"), null);
      const v2 = await store.put("attestation/0xaa", utf8("two"), v1);
      expect(v2).not.toBeNull();
      expect(v2).not.toBe(v1);
      const read = await store.get("attestation/0xaa");
      expect(fromUtf8(read.record?.value ?? new Uint8Array())).toBe("two");
      expect(read.record?.version).toBe(v2);
    });

    it("replace with a stale version fails with null and leaves the record unchanged", async () => {
      const store = await makeStore();
      const v1 = await store.put("block/0xaa", utf8("one"), null);
      const v2 = await store.put("block/0xaa", utf8("two"), v1);
      expect(await store.put("block/0xaa", utf8("three"), v1)).toBeNull();
      const read = await store.get("block/0xaa");
      expect(fromUtf8(read.record?.value ?? new Uint8Array())).toBe("two");
      expect(read.record?.version).toBe(v2);
    });

    it("replace of an absent key fails with null and creates nothing", async () => {
      const store = await makeStore();
      const v1 = await store.put("block/0xaa", utf8("one"), null);
      expect(await store.put("block/0xbb", utf8("two"), v1)).toBeNull();
      expect((await store.get("block/0xbb")).record).toBeNull();
    });

    it("keys are independent", async () => {
      const store = await makeStore();
      await store.put("block/0xaa", utf8("a"), null);
      await store.put("block/0xbb", utf8("b"), null);
      await store.put("attestation/0xaa", utf8("c"), null);
      expect(fromUtf8((await store.get("block/0xaa")).record?.value ?? new Uint8Array())).toBe("a");
      expect(fromUtf8((await store.get("block/0xbb")).record?.value ?? new Uint8Array())).toBe("b");
      expect(fromUtf8((await store.get("attestation/0xaa")).record?.value ?? new Uint8Array())).toBe("c");
    });

    it("of concurrent creates exactly one wins", async () => {
      const store = await makeStore();
      const results = await Promise.all(
        Array.from({length: 8}, (_, i) => store.put("block/0xaa", utf8(`v${i}`), null))
      );
      const winners = results.filter((v) => v !== null);
      expect(winners).toHaveLength(1);
      expect((await store.get("block/0xaa")).record?.version).toBe(winners[0]);
    });

    it("of concurrent replaces with the same expected version exactly one wins", async () => {
      const store = await makeStore();
      const v1 = await store.put("block/0xaa", utf8("one"), null);
      const results = await Promise.all(Array.from({length: 8}, (_, i) => store.put("block/0xaa", utf8(`v${i}`), v1)));
      const winners = results.filter((v) => v !== null);
      expect(winners).toHaveLength(1);
      expect((await store.get("block/0xaa")).record?.version).toBe(winners[0]);
    });

    it("a returned value is a copy", async () => {
      const store = await makeStore();
      await store.put("meta", utf8("one"), null);
      const read = await store.get("meta");
      read.record?.value.fill(0);
      expect(fromUtf8((await store.get("meta")).record?.value ?? new Uint8Array())).toBe("one");
    });

    it.runIf(opts.validatesKeys !== false)("rejects keys that are not plain path segments", async () => {
      const store = await makeStore();
      for (const key of ["", "/meta", "block/../meta", "block//0xaa", "a b", "block/0xaa/", "..", "a\\b"]) {
        await expect(store.get(key)).rejects.toThrow();
        await expect(store.put(key, utf8("x"), null)).rejects.toThrow();
      }
    });
  });
}

export interface HistorySuiteOptions {
  /** Number of segments used by the pagination test. Default 25. */
  manySegments?: number;
}

/** Behaviour every `IHistoryStore` backend must have (03c "Interface") */
export function describeHistoryStore(
  name: string,
  makeStore: () => Promise<IHistoryStore> | IHistoryStore,
  opts: HistorySuiteOptions = {}
): void {
  describe(`${name}: IHistoryStore contract`, () => {
    it("append names the next segment of an epoch and instance, starting at 0", async () => {
      const store = await makeStore();
      expect(await store.append(7, A, utf8("1"))).toBe(segmentName(7, A, 0));
      expect(await store.append(7, A, utf8("2"))).toBe(segmentName(7, A, 1));
      // another instance and another epoch count on their own
      expect(await store.append(7, B, utf8("3"))).toBe(segmentName(7, B, 0));
      expect(await store.append(8, A, utf8("4"))).toBe(segmentName(8, A, 0));
      expect(await store.append(7, A, utf8("5"))).toBe(segmentName(7, A, 2));
    });

    it("read returns what was appended", async () => {
      const store = await makeStore();
      const name = await store.append(7, A, utf8('{"a":1}'));
      const value = await store.read(name);
      expect(value).toBeInstanceOf(Uint8Array);
      expect(fromUtf8(value)).toBe('{"a":1}');
    });

    it("append continues after a removed lower sequence and never reuses a live name", async () => {
      const store = await makeStore();
      const n0 = await store.append(7, A, utf8("0"));
      const n1 = await store.append(7, A, utf8("1"));
      await store.remove(n0);
      expect(await store.append(7, A, utf8("2"))).toBe(segmentName(7, A, 2));
      expect(fromUtf8(await store.read(n1))).toBe("1");
    });

    it("lists names in ascending order", async () => {
      const store = await makeStore();
      for (const epoch of [2, 10, 1]) await store.append(epoch, A, utf8("x"));
      await store.append(2, B, utf8("x"));
      await store.append(2, A, utf8("x"));
      expect(await Array.fromAsync(store.list())).toEqual([
        segmentName(1, A, 0),
        segmentName(2, A, 0),
        segmentName(2, A, 1),
        segmentName(2, B, 0),
        segmentName(10, A, 0),
      ]);
    });

    it("lists an empty store as empty", async () => {
      const store = await makeStore();
      expect(await Array.fromAsync(store.list())).toEqual([]);
    });

    it("lists more segments than one page holds", async () => {
      const store = await makeStore();
      const count = opts.manySegments ?? 25;
      const expected: string[] = [];
      for (let epoch = 0; epoch < count; epoch++) expected.push(await store.append(epoch, A, utf8("x")));
      expect(await Array.fromAsync(store.list())).toEqual(expected);
    });

    it("remove deletes; removing again is not an error", async () => {
      const store = await makeStore();
      const name = await store.append(1, A, utf8("1"));
      await store.remove(name);
      expect(await Array.fromAsync(store.list())).toEqual([]);
      await expect(store.remove(name)).resolves.toBeUndefined();
    });

    it("read of a missing name throws", async () => {
      const store = await makeStore();
      await expect(store.read(segmentName(1, A, 0))).rejects.toThrow();
    });
  });
}
