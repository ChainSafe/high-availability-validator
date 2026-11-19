import {createCipheriv, createDecipheriv, randomBytes} from "node:crypto";
import {BUNDLE_AAD, BUNDLE_VERSION, BundleFile, KeyReleaseHeader} from "./types.js";

// Envelope encryption of a bundle (04): the payload under a random data key, AES-256-GCM.

export const DATA_KEY_BYTES = 32;
export const NONCE_BYTES = 12;
export const TAG_BYTES = 16;

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** `AES-256-GCM(plaintext) || tag` under `key`, AAD = bundle AAD */
export function seal(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array): Uint8Array {
  assertLength(key, DATA_KEY_BYTES, "key");
  assertLength(nonce, NONCE_BYTES, "nonce");
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(BUNDLE_AAD);
  return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

/** Inverse of `seal`. Throws if the key, nonce, AAD or ciphertext do not match. */
export function open(key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array): Uint8Array {
  assertLength(key, DATA_KEY_BYTES, "key");
  assertLength(nonce, NONCE_BYTES, "nonce");
  if (sealed.length < TAG_BYTES) throw new Error("Bundle ciphertext is shorter than its tag");
  const decipher = createDecipheriv("aes-256-gcm", key, nonce, {authTagLength: TAG_BYTES});
  decipher.setAAD(BUNDLE_AAD);
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
  try {
    return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)), decipher.final()]);
  } catch {
    // Node's message names the primitive only; say what it means for the bundle
    throw new Error("Bundle decryption failed: wrong key or modified bundle");
  }
}

export function encryptBundle(
  keyRelease: KeyReleaseHeader,
  encryptedDataKey: Uint8Array,
  dataKey: Uint8Array,
  payload: Uint8Array
): BundleFile {
  const nonce = randomBytes(NONCE_BYTES);
  return {
    version: BUNDLE_VERSION,
    keyRelease,
    encryptedDataKey: toBase64(encryptedDataKey),
    nonce: toBase64(nonce),
    ciphertext: toBase64(seal(dataKey, nonce, payload)),
  };
}

export interface ParsedBundle {
  keyRelease: KeyReleaseHeader;
  encryptedDataKey: Uint8Array;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
}

/** Parse and shape-check bundle file bytes. Nothing in the result is trusted yet. */
export function parseBundleFile(bytes: Uint8Array): ParsedBundle {
  let file: unknown;
  try {
    file = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes));
  } catch {
    throw new Error("Bundle file is not valid JSON");
  }
  if (!isObject(file)) throw new Error("Bundle file must be a JSON object");
  if (file.version !== BUNDLE_VERSION) throw new Error(`Unsupported bundle version: ${String(file.version)}`);
  const keyRelease = file.keyRelease;
  if (!isObject(keyRelease) || typeof keyRelease.type !== "string") {
    throw new Error("Bundle keyRelease must be an object with a string type");
  }
  return {
    keyRelease: keyRelease as KeyReleaseHeader,
    encryptedDataKey: fromBase64(file.encryptedDataKey, "encryptedDataKey"),
    nonce: fromBase64(file.nonce, "nonce"),
    ciphertext: fromBase64(file.ciphertext, "ciphertext"),
  };
}

export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

export function fromBase64(value: unknown, field: string): Uint8Array {
  // Buffer.from skips invalid characters silently, so check the alphabet first
  if (typeof value !== "string" || value.length % 4 !== 0 || !BASE64.test(value)) {
    throw new Error(`Bundle ${field} must be base64`);
  }
  return new Uint8Array(Buffer.from(value, "base64"));
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertLength(bytes: Uint8Array, length: number, name: string): void {
  if (bytes.length !== length) throw new Error(`Bundle ${name} must be ${length} bytes, got ${bytes.length}`);
}
