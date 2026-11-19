import {HISTORY_PREFIX} from "../constants.js";

/**
 * Keys and names become file paths, object keys and row keys. Allow only non-empty `/`-separated
 * segments of `[A-Za-z0-9._-]` that are not `.` or `..`.
 */
const SEGMENT_REGEX = /^[A-Za-z0-9._-]+$/;

export function assertStoreKey(key: string): void {
  const ok =
    typeof key === "string" &&
    key.length > 0 &&
    key.length <= 512 &&
    key.split("/").every((segment) => SEGMENT_REGEX.test(segment) && segment !== "." && segment !== "..");
  if (!ok) throw new Error(`Invalid store key: ${JSON.stringify(key)}`);
}

/** A history name: a valid store key under `history/` */
export function assertHistoryName(name: string): void {
  assertStoreKey(name);
  if (!name.startsWith(HISTORY_PREFIX)) throw new Error(`Invalid history name: ${JSON.stringify(name)}`);
}

/** Copy into a plain `Uint8Array` (drivers return `Buffer` or views over shared memory) */
export function toBytes(value: Uint8Array): Uint8Array {
  return new Uint8Array(value);
}
