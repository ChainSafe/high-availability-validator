import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {FileHistoryStore} from "../../../../src/historyStore/stores/file.js";
import {utf8} from "../../../utils/roots.js";
import {describeHistoryStore} from "../../../utils/storeSuites.js";

describe("historyStore / stores / FileHistoryStore", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "signer-file-store-"));
  });
  afterEach(async () => {
    await fs.rm(dir, {recursive: true, force: true});
  });

  describeHistoryStore("file", () => new FileHistoryStore({dir}));

  it("writes segments under history/<epoch>/", async () => {
    const store = new FileHistoryStore({dir});
    const name = await store.append(12, "aaaaaaaaaaaaaaaa", utf8("x"));
    expect(await fs.readFile(path.join(dir, ...name.split("/")), "utf8")).toBe("x");
  });

  it("rejects names outside history/ and path traversal", async () => {
    const store = new FileHistoryStore({dir});
    for (const name of ["meta", "history/../meta", "/etc/passwd", "history//x", ""]) {
      await expect(store.read(name)).rejects.toThrow();
      await expect(store.remove(name)).rejects.toThrow();
    }
  });
});
