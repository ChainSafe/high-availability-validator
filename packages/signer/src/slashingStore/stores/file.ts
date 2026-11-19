import {createHash, randomBytes} from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {isErrnoCode, readIfExists, syncDir} from "../../util/fs.js";
import {LockQueue} from "../../util/lockQueue.js";
import {assertStoreKey} from "../../util/storeKey.js";
import {ISlashingStore, StoreRead, Version} from "../interface.js";

// `file` backend (03). Dev, single signer, `--tee none` only: time is the local clock and
// the lock only works on a local file system.

const DEFAULT_LOCK_TIMEOUT_MS = 2000;
const LOCK_RETRY_MS = 10;

export interface FileSlashingStoreOptions {
  /** Directory that holds the records. Created if missing. */
  dir: string;
  /** Source of `serverTimeMs`. Default: local clock. */
  nowMs?: () => number;
  /** Max wait for another process's lock. Default 2000. */
  lockTimeoutMs?: number;
}

/**
 * One file per key under `dir`; the file content is the record value.
 * Version = SHA-256 of the content. Record contents never repeat (03: entries only advance),
 * so an equal version means an unchanged record.
 * `put` = lock file (exclusive create) + write to a temp file + fsync + rename over the target.
 */
export class FileSlashingStore implements ISlashingStore {
  private readonly dir: string;
  private readonly nowMs: () => number;
  private readonly lockTimeoutMs: number;
  private readonly lock = new LockQueue();

  constructor(opts: FileSlashingStoreOptions) {
    this.dir = path.resolve(opts.dir);
    this.nowMs = opts.nowMs ?? Date.now;
    this.lockTimeoutMs = opts.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  }

  async get(key: string): Promise<StoreRead> {
    const value = await readIfExists(this.pathOf(key));
    return {
      record: value === null ? null : {value, version: versionOf(value)},
      serverTimeMs: this.nowMs(),
    };
  }

  async put(key: string, value: Uint8Array, expected: Version | null): Promise<Version | null> {
    const target = this.pathOf(key);
    // In-process callers queue here; other processes are excluded by the lock file
    return this.lock.run(key, async () => {
      await fs.mkdir(path.dirname(target), {recursive: true});
      const lockPath = `${target}.lock`;
      await acquireLockFile(lockPath, this.lockTimeoutMs);
      try {
        const current = await readIfExists(target);
        const currentVersion = current === null ? null : versionOf(current);
        if (currentVersion !== expected) return null;
        await writeFileAtomic(target, value);
        return versionOf(value);
      } finally {
        await fs.rm(lockPath, {force: true});
      }
    });
  }

  private pathOf(key: string): string {
    assertStoreKey(key);
    return path.join(this.dir, ...key.split("/"));
  }
}

function versionOf(value: Uint8Array): Version {
  return createHash("sha256").update(value).digest("hex");
}

/** Write a temp file in the same directory, fsync it, rename it over the target, fsync the directory */
async function writeFileAtomic(target: string, value: Uint8Array): Promise<void> {
  const tmp = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const handle = await fs.open(tmp, "wx");
  try {
    await handle.writeFile(value);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.rm(tmp, {force: true});
    throw e;
  }
  await syncDir(path.dirname(target));
}

/**
 * Cross-process lock: exclusive create of `lockPath` holding the owner's pid.
 * A lock whose owner process no longer exists is removed.
 */
async function acquireLockFile(lockPath: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      const handle = await fs.open(lockPath, "wx");
      try {
        await handle.writeFile(String(process.pid));
      } finally {
        await handle.close();
      }
      return;
    } catch (e) {
      if (!isErrnoCode(e, "EEXIST")) throw e;
    }
    if (await isStaleLock(lockPath)) {
      await fs.rm(lockPath, {force: true});
      continue;
    }
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for lock ${lockPath}`);
    await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
  }
}

async function isStaleLock(lockPath: string): Promise<boolean> {
  let content: string;
  try {
    content = await fs.readFile(lockPath, "utf8");
  } catch (e) {
    // Released between our create attempt and this read
    return isErrnoCode(e, "ENOENT");
  }
  const pid = Number(content);
  // Empty: the owner created the file and has not written its pid yet
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return isErrnoCode(e, "ESRCH");
  }
}
