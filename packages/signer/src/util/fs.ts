import fs from "node:fs/promises";

// File system helpers shared by the `file` backends.

export function isErrnoCode(e: unknown, code: string): boolean {
  return (e as NodeJS.ErrnoException | undefined)?.code === code;
}

/** File content as a plain `Uint8Array`, or null if the file does not exist */
export async function readIfExists(file: string): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await fs.readFile(file));
  } catch (e) {
    if (isErrnoCode(e, "ENOENT")) return null;
    throw e;
  }
}

/** Make a rename or create durable. Not supported on every platform; best effort. */
export async function syncDir(dir: string): Promise<void> {
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(dir, "r");
    await handle.sync();
  } catch {
    // e.g. EISDIR / EPERM on Windows
  } finally {
    await handle?.close();
  }
}
