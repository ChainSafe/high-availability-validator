import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {FileSlashingStore} from "../../../../src/slashingStore/stores/file.js";
import {fromUtf8, utf8} from "../../../utils/roots.js";
import {describeSlashingStore} from "../../../utils/storeSuites.js";

// The tests that wait in real time for a lock timeout, a heartbeat or a stale owner are in
// test/e2e-mainnet/slashingStore/stores/file.test.ts

describe("slashingStore / stores / FileSlashingStore", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "signer-file-store-"));
  });
  afterEach(async () => {
    await fs.rm(dir, {recursive: true, force: true});
  });

  describeSlashingStore("file", () => new FileSlashingStore({dir}));

  it("stores the value as the file content, one file per key", async () => {
    const store = new FileSlashingStore({dir});
    await store.put("block/0xaa", utf8('{"a":1}'), null);
    expect(await fs.readFile(path.join(dir, "block", "0xaa"), "utf8")).toBe('{"a":1}');
  });

  it("serverTimeMs comes from the injected clock", async () => {
    const store = new FileSlashingStore({dir, nowMs: () => 42});
    expect((await store.get("meta")).serverTimeMs).toBe(42);
  });

  it("survives a restart: a new instance reads the same record and version", async () => {
    const version = await new FileSlashingStore({dir}).put("meta", utf8("one"), null);
    const read = await new FileSlashingStore({dir}).get("meta");
    expect(fromUtf8(read.record?.value ?? new Uint8Array())).toBe("one");
    expect(read.record?.version).toBe(version);
  });

  it("leaves no lock or temp files behind", async () => {
    const store = new FileSlashingStore({dir});
    const v1 = await store.put("block/0xaa", utf8("one"), null);
    await store.put("block/0xaa", utf8("two"), v1);
    await store.put("block/0xaa", utf8("three"), v1); // refused
    expect(await fs.readdir(path.join(dir, "block"))).toEqual(["0xaa"]);
  });

  it("two instances on one directory: of concurrent creates exactly one wins", async () => {
    const a = new FileSlashingStore({dir});
    const b = new FileSlashingStore({dir});
    const results = await Promise.all([
      a.put("block/0xaa", utf8("a1"), null),
      b.put("block/0xaa", utf8("b1"), null),
      a.put("block/0xaa", utf8("a2"), null),
      b.put("block/0xaa", utf8("b2"), null),
    ]);
    expect(results.filter((v) => v !== null)).toHaveLength(1);
  });

  it("removes a lock left by a process that no longer exists", async () => {
    await fs.mkdir(path.join(dir, "block"), {recursive: true});
    // pid 2^31 - 1 cannot be a live process
    await fs.writeFile(path.join(dir, "block", "0xaa.lock"), "2147483647");
    const store = new FileSlashingStore({dir, lockTimeoutMs: 500});
    expect(await store.put("block/0xaa", utf8("one"), null)).not.toBeNull();
  });

  describe("leftover locks", () => {
    // Found by killing a signer in the middle of writes: the key could never be written again
    it.each([
      ["an empty lock, old enough to be a leftover", "", true],
      ["garbage", "not a pid", true],
      ["a pid that does not exist", "2147483646", false],
      ["this process's pid from an earlier run", `${process.pid}`, false],
      ["this process's pid and another instance", `${process.pid} ${"ab".repeat(16)}`, false],
    ])("writes through %s", async (_name, content, old) => {
      const store = new FileSlashingStore({dir, lockTimeoutMs: 300});
      await fs.mkdir(path.join(dir, "block"), {recursive: true});
      const lock = path.join(dir, "block", "0xaa.lock");
      await fs.writeFile(lock, content);
      if (old) {
        const past = new Date(Date.now() - 60_000);
        await fs.utimes(lock, past, past);
      }
      expect(await store.put("block/0xaa", utf8("one"), null)).not.toBeNull();
      expect(await fs.readdir(path.join(dir, "block"))).toEqual(["0xaa"]);
    });

    it("removes any foreign lock once it owns the directory", async () => {
      const store = new FileSlashingStore({dir, lockTimeoutMs: 150});
      await store.acquire();
      await fs.mkdir(path.join(dir, "block"), {recursive: true});
      for (const content of ["", "1", "1 other-instance"]) {
        await fs.writeFile(path.join(dir, "block", "0xaa.lock"), content);
        expect(
          await store.put("block/0xaa", utf8(content), (await store.get("block/0xaa")).record?.version ?? null)
        ).not.toBeNull();
      }
      await store.release();
    });
  });

  describe("directory ownership", () => {
    const fast = {heartbeatMs: 40, staleMs: 250};

    it("is idempotent", async () => {
      const a = new FileSlashingStore({dir});
      await a.acquire(fast);
      await a.acquire(fast);
      await a.release();
      await a.release();
    });
  });
});
