import {Root} from "@lodestar/types";
import {fromHex} from "@lodestar/utils";
import {RecordDecodeError} from "./errors.js";

// JSON codec helpers for stored records. Decoders throw `RecordDecodeError`.

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", {fatal: true});

const DECIMAL_REGEX = /^(0|[1-9][0-9]*)$/;
const ROOT_REGEX = /^0x[0-9a-fA-F]{64}$/;

export function encodeJson(value: unknown): Uint8Array {
  return textEncoder.encode(JSON.stringify(value));
}

export function parseJson(bytes: Uint8Array): unknown {
  let text: string;
  try {
    text = textDecoder.decode(bytes);
  } catch {
    throw new RecordDecodeError("Invalid UTF-8");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new RecordDecodeError("Invalid JSON");
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Require an object with exactly `keys` */
export function asObject(value: unknown, keys: string[], what: string): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new RecordDecodeError(`${what}: not an object`);
  }
  const actual = Object.keys(value);
  if (actual.length !== keys.length || !keys.every((k) => Object.hasOwn(value, k))) {
    throw new RecordDecodeError(`${what}: expected fields ${keys.join(",")}`);
  }
  return value;
}

export function asUint(value: unknown, what: string): number {
  if (typeof value !== "string" || !DECIMAL_REGEX.test(value)) {
    throw new RecordDecodeError(`${what}: not a decimal string`);
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new RecordDecodeError(`${what}: out of range`);
  }
  return n;
}

export function asRoot(value: unknown, what: string): Root {
  if (typeof value !== "string" || !ROOT_REGEX.test(value)) {
    throw new RecordDecodeError(`${what}: not a 32 byte 0x-hex root`);
  }
  return fromHex(value);
}

export function asArray(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new RecordDecodeError(`${what}: not an array`);
  }
  return value;
}
