import fs from "node:fs/promises";
import path from "node:path";
import {Epoch} from "@lodestar/types";
import {HISTORY_PREFIX} from "../../constants.js";
import {isErrnoCode, readIfExists, syncDir} from "../../util/fs.js";
import {assertHistoryName} from "../../util/storeKey.js";
import {IHistoryStore} from "../interface.js";
import {parseSegmentName, segmentName} from "../segment.js";

// `file` backend (03c). Dev, single signer, `--tee none` only.

export interface FileHistoryStoreOptions {
  /** Directory that holds `history/<epoch>/<instanceId>-<seq>.json`. Created if missing. */
  dir: string;
}

export class FileHistoryStore implements IHistoryStore {
  private readonly dir: string;

  constructor(opts: FileHistoryStoreOptions) {
    this.dir = path.resolve(opts.dir);
  }

  async append(epoch: Epoch, instanceId: string, value: Uint8Array): Promise<string> {
    const first = segmentName(epoch, instanceId, 0);
    const epochDirName = path.posix.dirname(first);
    const epochDir = this.pathOf(epochDirName);
    await fs.mkdir(epochDir, {recursive: true});

    let seq = 0;
    for (const file of await fs.readdir(epochDir)) {
      const parsed = parseSegmentName(`${epochDirName}/${file}`);
      if (parsed !== null && parsed.epoch === epoch && parsed.instanceId === instanceId) {
        seq = Math.max(seq, parsed.seq + 1);
      }
    }

    const name = segmentName(epoch, instanceId, seq);
    // "wx": create-only, fails with EEXIST if the name exists
    const handle = await fs.open(this.pathOf(name), "wx");
    try {
      await handle.writeFile(value);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await syncDir(epochDir);
    return name;
  }

  async *list(): AsyncIterable<string> {
    const root = path.join(this.dir, ...HISTORY_PREFIX.split("/").filter(Boolean));
    const names: string[] = [];
    const walk = async (dir: string, prefix: string): Promise<void> => {
      let entries: import("node:fs").Dirent[];
      try {
        entries = await fs.readdir(dir, {withFileTypes: true});
      } catch (e) {
        if (isErrnoCode(e, "ENOENT")) return;
        throw e;
      }
      for (const entry of entries) {
        if (entry.isDirectory()) await walk(path.join(dir, entry.name), `${prefix}${entry.name}/`);
        else if (entry.isFile()) names.push(`${prefix}${entry.name}`);
      }
    };
    await walk(root, HISTORY_PREFIX);
    // Byte order, as the other backends
    names.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    yield* names;
  }

  async read(name: string): Promise<Uint8Array> {
    const value = await readIfExists(this.pathOf(name));
    if (value === null) throw new Error(`History item not found: ${name}`);
    return value;
  }

  async remove(name: string): Promise<void> {
    await fs.rm(this.pathOf(name), {force: true});
  }

  private pathOf(name: string): string {
    assertHistoryName(name);
    return path.join(this.dir, ...name.split("/"));
  }
}
