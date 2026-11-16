import {describe, expect, it} from "vitest";
import {MemorySlashingStore} from "../../../../src/slashingStore/stores/memory.js";
import {fromUtf8, utf8} from "../../../utils/roots.js";
import {describeSlashingStore} from "../../../utils/storeSuites.js";

describe("slashingStore / stores / MemorySlashingStore", () => {
  it("get of an absent key returns null with server time", async () => {
    const store = new MemorySlashingStore({nowMs: () => 1234});
    await expect(store.get("k")).resolves.toEqual({record: null, serverTimeMs: 1234});
  });

  it("create-only put succeeds once", async () => {
    const store = new MemorySlashingStore();
    const v1 = await store.put("k", utf8("a"), null);
    expect(v1).not.toBeNull();
    expect(await store.put("k", utf8("b"), null)).toBeNull();
    const read = await store.get("k");
    expect(read.record?.version).toBe(v1);
    expect(fromUtf8(read.record?.value ?? new Uint8Array())).toBe("a");
  });

  it("conditional put requires the current version", async () => {
    const store = new MemorySlashingStore();
    const v1 = await store.put("k", utf8("a"), null);
    if (v1 === null) throw Error("put failed");
    const v2 = await store.put("k", utf8("b"), v1);
    expect(v2).not.toBeNull();
    expect(v2).not.toBe(v1);
    expect(await store.put("k", utf8("c"), v1)).toBeNull();
    expect(await store.put("absent", utf8("c"), v1)).toBeNull();
    const read = await store.get("k");
    expect(fromUtf8(read.record?.value ?? new Uint8Array())).toBe("b");
  });

  it("copies values", async () => {
    const store = new MemorySlashingStore();
    const value = utf8("a");
    await store.put("k", value, null);
    value[0] = 0;
    const read = await store.get("k");
    expect(fromUtf8(read.record?.value ?? new Uint8Array())).toBe("a");
  });
});

describeSlashingStore("memory", () => new MemorySlashingStore(), {validatesKeys: false});
