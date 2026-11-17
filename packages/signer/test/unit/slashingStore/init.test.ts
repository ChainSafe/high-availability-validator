import {describe, expect, it} from "vitest";
import {META_KEY} from "../../../src/constants.js";
import {decodeMetaRecord} from "../../../src/slashingProtection/records.js";
import {initSlashingStore} from "../../../src/slashingStore/init.js";
import {ISlashingStore} from "../../../src/slashingStore/interface.js";
import {MemorySlashingStore} from "../../../src/slashingStore/stores/memory.js";
import {SignerErrorCode} from "../../../src/util/errors.js";
import {root, utf8} from "../../utils/roots.js";

describe("slashingStore / initSlashingStore", () => {
  it("creates meta on an empty store", async () => {
    const store = new MemorySlashingStore();
    await initSlashingStore(store, root(1));
    const read = await store.get(META_KEY);
    if (read.record === null) throw Error("no meta");
    expect(decodeMetaRecord(read.record.value)).toEqual({version: 1, genesisValidatorsRoot: root(1)});
  });

  it("succeeds when an identical meta exists", async () => {
    const store = new MemorySlashingStore();
    await initSlashingStore(store, root(1));
    await expect(initSlashingStore(store, root(1))).resolves.toBeUndefined();
  });

  it("rejects when a different meta exists", async () => {
    const store = new MemorySlashingStore();
    await initSlashingStore(store, root(1));
    await expect(initSlashingStore(store, root(2))).rejects.toMatchObject({code: SignerErrorCode.INTERNAL});
  });

  it("rejects when the existing meta is corrupt", async () => {
    const store = new MemorySlashingStore();
    await store.put(META_KEY, utf8("garbage"), null);
    await expect(initSlashingStore(store, root(1))).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
  });

  it("maps store errors to STORE_UNAVAILABLE", async () => {
    const store: ISlashingStore = {
      get: async () => {
        throw Error("down");
      },
      put: async () => {
        throw Error("down");
      },
    };
    await expect(initSlashingStore(store, root(1))).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
  });
});
