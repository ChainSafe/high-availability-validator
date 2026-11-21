import {createHash, randomBytes} from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {isErrnoCode, readIfExists, syncDir} from "../../util/fs.js";
import {LockQueue} from "../../util/lockQueue.js";
import {assertStoreKey} from "../../util/storeKey.js";
import {ISlashingStore, StoreRead, Version} from "../interface.js";

// `file` backend (03). Dev, single signer, `--tee none` only: time is the local clock and
// the lock only works on a local file system.

const DEFAULT_LOCK_TIMEOUT_MS = 2000;
const LOCK_RETRY_MS = 10;
/** A lock file that cannot be parsed is a leftover once it is this old */
const UNREADABLE_LOCK_STALE_MS = 5000;
const OWNER_FILE = "owner.lock";
const DEFAULT_OWNER_HEARTBEAT_MS = 1000;
const DEFAULT_OWNER_STALE_MS = 5000;

export interface AcquireOptions {
  /**
   * Called once if another process takes the directory over, or the owner file disappears.
   * The store refuses every later `put`; the application must stop signing.
   */
  onLost?: (reason: string) => void;
  /** How often the owner file is refreshed. Default 1000. */
  heartbeatMs?: number;
  /** An owner file not refreshed for this long belongs to a dead process. Default 5000. */
  staleMs?: number;
}

interface OwnerRecord {
  /** The store instance that holds the directory */
  instanceId: string;
  /** The process it lives in: tells a previous process with the same pid from this one */
  processId: string;
  pid: number;
  host: string;
}

/** Unique per process. A lock or owner file that names this pid but another id is a dead process's. */
const PROCESS_ID = randomBytes(16).toString("hex");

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
  private readonly instanceId = randomBytes(16).toString("hex");
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private owned = false;
  private lost: string | null = null;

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

  /**
   * Claim the directory for this process: one signer per directory (03). Rejects if another live
   * signer holds it. With the claim held, every lock file found in the directory that this
   * instance did not write is a leftover of a dead process and is removed, whatever pid it names:
   * in a container the dead process and this one usually have the same pid.
   *
   * A killed owner is replaced after `staleMs` without a refresh, or at once when its pid no
   * longer exists on this host. `release()` gives the claim up immediately.
   */
  async acquire(opts: AcquireOptions = {}): Promise<void> {
    if (this.owned) return;
    const heartbeatMs = opts.heartbeatMs ?? DEFAULT_OWNER_HEARTBEAT_MS;
    const staleMs = opts.staleMs ?? DEFAULT_OWNER_STALE_MS;
    const ownerPath = path.join(this.dir, OWNER_FILE);
    await fs.mkdir(this.dir, {recursive: true});
    const mine: OwnerRecord = {
      instanceId: this.instanceId,
      processId: PROCESS_ID,
      pid: process.pid,
      host: os.hostname(),
    };
    const content = JSON.stringify(mine);

    while (!(await createWithContent(ownerPath, content))) {
      const current = await readOwner(ownerPath);
      if (current === "absent") continue;
      const holder = current.record;
      if (holder?.instanceId === this.instanceId) break;

      const deadHere = holder !== null && holder.host === mine.host && !(await isProcessAlive(holder.pid));
      // Same host and pid, another process id: a previous run of this container. It cannot be alive.
      const previousSelf =
        holder !== null && holder.host === mine.host && holder.pid === mine.pid && holder.processId !== PROCESS_ID;
      if (!deadHere && !previousSelf) {
        // Unknown liveness (another host, or a pid that exists): only its heartbeat can tell
        const waitMs = Math.max(0, current.mtimeMs + staleMs - Date.now());
        if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs + 50));
        const later = await readOwner(ownerPath);
        if (later === "absent") continue;
        if (later.mtimeMs !== current.mtimeMs) {
          const who = later.record === null ? "" : ` (pid ${later.record.pid} on ${later.record.host})`;
          throw new Error(`Data directory ${this.dir} is in use by another signer${who}`);
        }
      }
      // Take over: replace the file, then check that this instance is the one that won
      await replaceWithContent(ownerPath, content);
      await new Promise((resolve) => setTimeout(resolve, Math.min(heartbeatMs, 200)));
      const after = await readOwner(ownerPath);
      if (after === "absent" || after.record?.instanceId !== this.instanceId) {
        throw new Error(`Data directory ${this.dir} was claimed by another signer`);
      }
      break;
    }

    this.owned = true;
    this.heartbeat = setInterval(() => {
      void this.refreshOwner(ownerPath, opts.onLost);
    }, heartbeatMs);
    this.heartbeat.unref();
  }

  /** Give the directory up. Idempotent. */
  async release(): Promise<void> {
    if (this.heartbeat !== null) clearInterval(this.heartbeat);
    this.heartbeat = null;
    if (!this.owned) return;
    this.owned = false;
    const ownerPath = path.join(this.dir, OWNER_FILE);
    const current = await readOwner(ownerPath).catch(() => "absent" as const);
    if (current !== "absent" && current.record?.instanceId === this.instanceId) {
      await fs.rm(ownerPath, {force: true});
    }
  }

  private async refreshOwner(ownerPath: string, onLost: AcquireOptions["onLost"]): Promise<void> {
    if (this.lost !== null) return;
    let reason: string | null = null;
    try {
      const current = await readOwner(ownerPath);
      if (current === "absent") reason = "owner file was removed";
      else if (current.record === null) reason = "owner file is unreadable";
      else if (current.record.instanceId !== this.instanceId) {
        reason = `taken over by pid ${current.record.pid} on ${current.record.host}`;
      } else {
        const now = new Date();
        await fs.utimes(ownerPath, now, now);
      }
    } catch {
      // A transient file system error is not a takeover; the next beat tries again
      return;
    }
    if (reason !== null) {
      this.lost = reason;
      if (this.heartbeat !== null) clearInterval(this.heartbeat);
      this.heartbeat = null;
      onLost?.(reason);
    }
  }

  async put(key: string, value: Uint8Array, expected: Version | null): Promise<Version | null> {
    if (this.lost !== null) throw new Error(`Data directory ${this.dir} is no longer owned: ${this.lost}`);
    const target = this.pathOf(key);
    // In-process callers queue here; other processes are excluded by the lock file
    return this.lock.run(key, async () => {
      await fs.mkdir(path.dirname(target), {recursive: true});
      const lockPath = `${target}.lock`;
      await acquireLockFile(lockPath, this.lockTimeoutMs, this.owned);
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
 * Cross-process lock: exclusive create of `lockPath` holding the owner's pid and process id.
 * The file appears with its content already in it, so a reader never sees a half-written lock.
 * A leftover lock is removed: see `isStaleLock`.
 */
async function acquireLockFile(lockPath: string, timeoutMs: number, owned: boolean): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    if (await createWithContent(lockPath, `${process.pid} ${PROCESS_ID}`)) return;
    if (await isStaleLock(lockPath, owned)) {
      await fs.rm(lockPath, {force: true});
      continue;
    }
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for lock ${lockPath}`);
    await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
  }
}

/**
 * Is the lock a leftover of a process that no longer holds it?
 * - Written by this process: no (another caller in this process holds it).
 * - This process owns the directory (`acquire`): yes, no other process may be writing here.
 * - Names this process's pid but another process id: yes, a previous process that had this pid.
 * - Names a pid that does not exist: yes.
 * - Unreadable (empty or garbage, e.g. written by an older version that was killed between
 *   creating and filling it): yes once it is older than `UNREADABLE_LOCK_STALE_MS`.
 */
async function isStaleLock(lockPath: string, owned: boolean): Promise<boolean> {
  let content: string;
  let mtimeMs: number;
  try {
    content = await fs.readFile(lockPath, "utf8");
    mtimeMs = (await fs.stat(lockPath)).mtimeMs;
  } catch (e) {
    // Released between our create attempt and this read
    return isErrnoCode(e, "ENOENT");
  }
  const [pidText, lockProcessId] = content.trim().split(" ");
  const pid = Number(pidText);
  if (!Number.isInteger(pid) || pid <= 0) return Date.now() - mtimeMs > UNREADABLE_LOCK_STALE_MS || owned;
  if (lockProcessId === PROCESS_ID) return false;
  if (owned) return true;
  if (pid === process.pid) return true;
  return !(await isProcessAlive(pid));
}

async function isProcessAlive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it exists and belongs to someone else
    return !isErrnoCode(e, "ESRCH");
  }
}

/** Create `target` with `content` in one step (hard link of a finished temp file). False if it exists. */
async function createWithContent(target: string, content: string): Promise<boolean> {
  const tmp = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(tmp, content, {flag: "wx"});
  try {
    await fs.link(tmp, target);
    return true;
  } catch (e) {
    if (isErrnoCode(e, "EEXIST")) return false;
    throw e;
  } finally {
    await fs.rm(tmp, {force: true});
  }
}

async function replaceWithContent(target: string, content: string): Promise<void> {
  const tmp = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(tmp, content, {flag: "wx"});
  try {
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.rm(tmp, {force: true});
    throw e;
  }
}

/** `record` is null when the file exists but does not parse */
async function readOwner(ownerPath: string): Promise<"absent" | {record: OwnerRecord | null; mtimeMs: number}> {
  let text: string;
  let mtimeMs: number;
  try {
    text = await fs.readFile(ownerPath, "utf8");
    mtimeMs = (await fs.stat(ownerPath)).mtimeMs;
  } catch (e) {
    if (isErrnoCode(e, "ENOENT")) return "absent";
    throw e;
  }
  try {
    const record = JSON.parse(text) as Partial<OwnerRecord>;
    if (
      typeof record.instanceId === "string" &&
      typeof record.processId === "string" &&
      typeof record.pid === "number" &&
      typeof record.host === "string"
    ) {
      return {record: record as OwnerRecord, mtimeMs};
    }
  } catch {
    // fall through
  }
  return {record: null, mtimeMs};
}
