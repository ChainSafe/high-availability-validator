import {createDecipheriv, createHash, pbkdf2, scrypt, timingSafeEqual} from "node:crypto";
import fs from "node:fs";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import {VRF_VALUE_SIZE, XMSS_PUBKEY_SIZE} from "@lodestar/signer";
import {fromHex, sleep} from "@lodestar/utils";

// ERC-8519 keystore decryption and genesis-tool `.xmss`/`.vrf` fixed-record range file reader
// (exact parity with ChainSafe/lodestar@970401c `erc8519.ts` + `pqKeyFiles.ts`).

const ERC8519_VERSION = 5;
const ERC8519_SCHEME = "leanxmss";
const DECRYPTION_KEY_SIZE = 64;
const ACCOUNT_SEED_SIZE = 32;
const IV_SIZE = 16;
const SCRYPT_MAX_MEMORY = 512 * 1024 * 1024;

const CACHE_HEADER_SIZE = 8;
const XMSS_CACHE_HEIGHT = 10;
const XMSS_CACHE_NODE_SIZE = 20;
const FETCH_ATTEMPTS = 3;
const FETCH_TIMEOUT_MS = 60_000;

export interface XmssKeyRange {
  first: number;
  last: number;
}

type Module = {function: string; params: Record<string, unknown>; message: string};

export interface Erc8519Keystore {
  crypto: {kdf: Module; checksum: Module; cipher: Module};
  scheme: string;
  pubkey: string;
  path: string;
  version: number;
}

export function parseXmssKeyRange(value: string, label = "range"): XmssKeyRange {
  const match = /^\s*(\d+)\s*:\s*(\d+)\s*$/.exec(value);
  const first = match ? Number(match[1]) : Number.NaN;
  const last = match ? Number(match[2]) : Number.NaN;
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last < first || last >= 2 ** 32) {
    throw new Error(`Invalid ${label} "${value}", expected first:last`);
  }
  return {first, last};
}

export function parseErc8519Keystore(raw: Record<string, unknown>): {
  keystore: Erc8519Keystore;
  xmssPubkey: Uint8Array;
} {
  const keystore = raw as unknown as Erc8519Keystore;
  if (keystore.version !== ERC8519_VERSION) {
    throw new Error(`Keystore version ${String(keystore.version)} is not ${ERC8519_VERSION}`);
  }
  if (keystore.scheme !== ERC8519_SCHEME) {
    throw new Error(`Keystore scheme ${String(keystore.scheme)} is not ${ERC8519_SCHEME}`);
  }
  if (typeof keystore.pubkey !== "string" || !/^[0-9a-fA-F]*$/.test(keystore.pubkey)) {
    throw new Error("Keystore pubkey must be hex without 0x prefix");
  }
  const xmssPubkey = fromHex(keystore.pubkey);
  if (xmssPubkey.length !== XMSS_PUBKEY_SIZE) {
    throw new Error(`Keystore pubkey of ${xmssPubkey.length} bytes is not ${XMSS_PUBKEY_SIZE} bytes`);
  }
  return {keystore, xmssPubkey};
}

/** Extract ERC-8517 account index from `m/5326/3600/<chainId>/0/<account>`, if present. */
export function parseErc8517AccountIndex(keystorePath: unknown): number | undefined {
  if (typeof keystorePath !== "string" || keystorePath === "") return undefined;
  const match = /^m\/5326\/3600\/\d+\/0\/(\d+)$/.exec(keystorePath);
  if (match === null) return undefined;
  const account = Number(match[1]);
  return Number.isSafeInteger(account) && account < 2 ** 31 ? account : undefined;
}

export async function decryptErc8519Keystore(keystore: Erc8519Keystore, password: string): Promise<Uint8Array> {
  const {kdf, checksum, cipher} = keystore.crypto;
  if (checksum.function !== "sha256") {
    throw new Error(`Unsupported checksum function ${checksum.function}`);
  }
  if (cipher.function !== "aes-256-ctr") {
    throw new Error(`Unsupported cipher function ${cipher.function}`);
  }
  const iv = fromHex(String(cipher.params.iv));
  if (iv.length !== IV_SIZE) {
    throw new Error(`Cipher iv of ${iv.length} bytes is not ${IV_SIZE} bytes`);
  }
  const cipherMessage = fromHex(cipher.message);

  const key = await deriveDecryptionKey(kdf, encodePassword(password));
  const half = DECRYPTION_KEY_SIZE / 2;
  const expected = createHash("sha256").update(key.subarray(half)).update(cipherMessage).digest();
  const actual = fromHex(checksum.message);
  if (actual.length !== expected.length || !timingSafeEqual(expected, actual)) {
    throw new Error("Invalid keystore password");
  }

  const decipher = createDecipheriv("aes-256-ctr", key.subarray(0, half), iv);
  const accountSeed = Buffer.concat([decipher.update(cipherMessage), decipher.final()]);
  if (accountSeed.length !== ACCOUNT_SEED_SIZE) {
    throw new Error(`Keystore secret of ${accountSeed.length} bytes is not ${ACCOUNT_SEED_SIZE} bytes`);
  }
  return new Uint8Array(accountSeed);
}

async function deriveDecryptionKey(kdf: Module, password: Buffer): Promise<Buffer> {
  const {dklen, salt} = kdf.params;
  if (dklen !== DECRYPTION_KEY_SIZE) {
    throw new Error(`KDF dklen ${String(dklen)} is not ${DECRYPTION_KEY_SIZE}`);
  }
  const saltBytes = fromHex(String(salt));
  switch (kdf.function) {
    case "scrypt": {
      const {n, r, p} = kdf.params;
      if (typeof n !== "number" || typeof r !== "number" || typeof p !== "number") {
        throw new Error("Invalid scrypt params");
      }
      return new Promise((resolve, reject) =>
        scrypt(password, saltBytes, DECRYPTION_KEY_SIZE, {N: n, r, p, maxmem: SCRYPT_MAX_MEMORY}, (err, key) =>
          err ? reject(err) : resolve(key)
        )
      );
    }
    case "pbkdf2": {
      const {c, prf} = kdf.params;
      if (prf !== "hmac-sha256" || typeof c !== "number" || c <= 0) {
        throw new Error("Invalid pbkdf2 params");
      }
      return promisify(pbkdf2)(password, saltBytes, c, DECRYPTION_KEY_SIZE, "sha256");
    }
    default:
      throw new Error(`Unsupported KDF function ${kdf.function}`);
  }
}

function encodePassword(password: string): Buffer {
  const chars = Array.from(password.normalize("NFKD")).filter((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code > 0x1f && (code < 0x7f || code > 0x9f);
  });
  return Buffer.from(chars.join(""), "utf8");
}

function nodesAtHeight({first, last}: XmssKeyRange, height: number): number {
  return Math.floor(last / 2 ** height) - Math.floor(first / 2 ** height) + 1;
}

export function xmssCacheRecordSize(range: XmssKeyRange): number {
  return CACHE_HEADER_SIZE + XMSS_CACHE_NODE_SIZE * nodesAtHeight(range, XMSS_CACHE_HEIGHT);
}

export function vrfStateRecordSize({first, last}: XmssKeyRange): number {
  const height = Math.ceil((last === first ? 0 : (last - first).toString(2).length) / 2);
  return VRF_VALUE_SIZE + CACHE_HEADER_SIZE + VRF_VALUE_SIZE * nodesAtHeight({first, last}, height);
}

export interface PqKeyFile {
  read(account: number, size: number): Promise<Uint8Array | null>;
  close(): Promise<void>;
}

export function openPqKeyFile(location: string): PqKeyFile {
  if (/^https?:\/\//i.test(location)) {
    return new HttpPqKeyFile(location);
  }
  return new LocalPqKeyFile(location.startsWith("file:") ? fileURLToPath(location) : location);
}

class LocalPqKeyFile implements PqKeyFile {
  private handle: Promise<fs.promises.FileHandle> | null = null;
  constructor(private readonly filePath: string) {}

  async read(account: number, size: number): Promise<Uint8Array | null> {
    this.handle ??= fs.promises.open(this.filePath, "r");
    const record = new Uint8Array(size);
    const {bytesRead} = await (await this.handle).read(record, 0, size, account * size);
    return bytesRead === size ? record : null;
  }

  async close(): Promise<void> {
    const handle = await this.handle?.catch(() => null);
    await handle?.close();
  }
}

class HttpPqKeyFile implements PqKeyFile {
  constructor(private readonly url: string) {}

  async read(account: number, size: number): Promise<Uint8Array | null> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.readRange(account * size, size);
      } catch (e) {
        const retryable = !(e instanceof HttpStatusError) || e.status >= 500;
        if (!retryable || attempt >= FETCH_ATTEMPTS) throw e;
        await sleep(1000 * attempt);
      }
    }
  }

  private async readRange(start: number, size: number): Promise<Uint8Array | null> {
    const res = await fetch(this.url, {
      headers: {range: `bytes=${start}-${start + size - 1}`},
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (res.status === 416) {
      await res.body?.cancel();
      return null;
    }
    if (res.status !== 206) {
      await res.body?.cancel();
      throw new HttpStatusError(this.url, res.status);
    }
    const record = new Uint8Array(await res.arrayBuffer());
    return record.length === size ? record : null;
  }

  async close(): Promise<void> {}
}

class HttpStatusError extends Error {
  constructor(
    url: string,
    readonly status: number
  ) {
    super(`${url} answered a range request with status ${status}`);
  }
}
