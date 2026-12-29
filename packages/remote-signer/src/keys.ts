import fs from "node:fs";
import path from "node:path";
import {Keystore} from "@chainsafe/bls-keystore";
import {
  KeyMaterial,
  KeyScheme,
  LeanPqBackend,
  LeanVrfTree,
  LeanXmssKey,
  VRF_VALUE_SIZE,
  loadNativeLeanPqBackend,
} from "@lodestar/signer";
import {fromHex, toHex} from "@lodestar/utils";
import {KeyPayload, LeanXmssKeyPayload} from "./bundle/types.js";
import {
  PqKeyFile,
  XmssKeyRange,
  decryptErc8519Keystore,
  openPqKeyFile,
  parseErc8517AccountIndex,
  parseErc8519Keystore,
  vrfStateRecordSize,
  xmssCacheRecordSize,
} from "./pq/erc8519.js";

const SECRET_KEY_BYTES = 32;

export interface ResolveKeysOptions {
  /** Test seam for injecting a mock leanXMSS/leanVRF backend without AVX-512 hardware. */
  pqBackend?: LeanPqBackend;
}

/**
 * Turn payload keys into secret keys (06 boot step 6). Keystores are decrypted one at a time:
 * each scrypt run needs ~256 MiB. The caller zeroes BLS `secretKey` after `signer.addKey`;
 * leanXMSS raw account/XMSS/VRF seeds are zeroed immediately after constructing native handles.
 * Error messages name the key by index only.
 */
export async function resolveKeys(keys: KeyPayload[], opts: ResolveKeysOptions = {}): Promise<KeyMaterial[]> {
  const resolved: KeyMaterial[] = [];
  const openFiles = new Map<string, PqKeyFile>();
  let pqBackend: LeanPqBackend | undefined = opts.pqBackend;

  const getFile = (location: string): PqKeyFile => {
    let file = openFiles.get(location);
    if (file === undefined) {
      file = openPqKeyFile(location);
      openFiles.set(location, file);
    }
    return file;
  };

  try {
    for (const [i, key] of keys.entries()) {
      if (key.scheme === "leanxmss") {
        pqBackend ??= loadNativeLeanPqBackend();
        resolved.push(await resolveLeanXmssKey(i, key, pqBackend, getFile));
        continue;
      }
      let secretKey: Uint8Array;
      if ("secretKey" in key) {
        secretKey = fromHex(key.secretKey);
      } else {
        try {
          secretKey = await Keystore.fromObject(key.keystore).decrypt(key.password);
        } catch (e) {
          throw new Error(`Key ${i}: keystore decryption failed: ${(e as Error).message}`);
        }
      }
      if (secretKey.length !== SECRET_KEY_BYTES)
        throw new Error(`Key ${i}: secret key must be ${SECRET_KEY_BYTES} bytes`);
      resolved.push({scheme: KeyScheme.bls12381, secretKey});
    }
  } finally {
    await Promise.all(Array.from(openFiles.values(), (f) => f.close()));
  }
  return resolved;
}

async function resolveLeanXmssKey(
  index: number,
  key: LeanXmssKeyPayload,
  backend: LeanPqBackend,
  getFile: (location: string) => PqKeyFile
): Promise<KeyMaterial> {
  const {keystore, xmssPubkey} = parseErc8519Keystore(key.keystore);
  let accountSeed: Uint8Array;
  try {
    accountSeed = await decryptErc8519Keystore(keystore, key.password);
  } catch (e) {
    throw new Error(`Key ${index}: ERC-8519 keystore decryption failed: ${(e as Error).message}`);
  }

  const xmssSeed = backend.pqXmssSeed(accountSeed);
  const vrfSeed = backend.pqVrfSeed(accountSeed);
  accountSeed.fill(0);

  const account = key.account ?? parseErc8517AccountIndex(keystore.path);
  try {
    let xmssKey: LeanXmssKey | null = null;
    if (key.xmssCacheUrl !== undefined && account !== undefined) {
      const record = await getFile(key.xmssCacheUrl).read(account, xmssCacheRecordSize(key.xmssLeaves));
      if (record === null) {
        throw new Error(`Key ${index}: XMSS cache file has no record for account ${account}`);
      }
      xmssKey = backend.xmssKeyFromCache(xmssSeed, xmssPubkey, record);
      if (xmssKey.firstLeaf() !== key.xmssLeaves.first || xmssKey.lastLeaf() !== key.xmssLeaves.last) {
        throw new Error(
          `Key ${index}: XMSS cache range ${xmssKey.firstLeaf()}:${xmssKey.lastLeaf()} != ${key.xmssLeaves.first}:${key.xmssLeaves.last}`
        );
      }
    }
    xmssKey ??= await backend.generateXmssKey(xmssSeed, key.xmssLeaves.first, key.xmssLeaves.last);
    if (toHex(xmssKey.publicKey()).toLowerCase() !== toHex(xmssPubkey).toLowerCase()) {
      throw new Error(`Key ${index}: derived XMSS public key does not match keystore pubkey`);
    }

    let vrfTree: LeanVrfTree | null = null;
    if (key.vrfStateUrl !== undefined && account !== undefined) {
      const record = await getFile(key.vrfStateUrl).read(account, vrfStateRecordSize(key.vrfSlots));
      if (record !== null) {
        try {
          const candidate = backend.vrfTreeFromCache(
            vrfSeed,
            record.subarray(0, VRF_VALUE_SIZE),
            record.subarray(VRF_VALUE_SIZE)
          );
          if (candidate.firstSlot() === key.vrfSlots.first && candidate.lastSlot() === key.vrfSlots.last) {
            vrfTree = candidate;
          }
        } catch {
          // Small ranges (< 2^18 + 1 slots) do not use cached VRF state in leanVRF; fall back to fast build.
        }
      }
    }
    vrfTree ??= await backend.buildVrfTree(vrfSeed, key.vrfSlots.first, key.vrfSlots.last);

    return {scheme: KeyScheme.leanXmss, xmssKey, vrfTree};
  } finally {
    xmssSeed.fill(0);
    vrfSeed.fill(0);
  }
}

/**
 * Same lookup as lodestar's `--importKeystores`: each path is a file or a directory searched
 * recursively; `*.json` files are keystores, except `deposit_data-*.json`.
 */
export function findKeystoreFiles(paths: string[]): string[] {
  const files: string[] = [];
  for (const p of paths) collectFiles(path.resolve(p), files);
  return files.filter(isVotingKeystore).sort();
}

export function isVotingKeystore(filename: string): boolean {
  return filename.endsWith(".json") && !/deposit_data-\d+\.json$/i.test(filename);
}

/** Read keystore files into payload keys, all with one password */
export function readKeystoreFiles(files: string[], password: string): KeyPayload[] {
  return files.map((file): KeyPayload => {
    let keystore: unknown;
    try {
      keystore = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      throw new Error(`Keystore ${file} is not readable JSON: ${(e as Error).message}`);
    }
    if (typeof keystore !== "object" || keystore === null || Array.isArray(keystore)) {
      throw new Error(`Keystore ${file} must be a JSON object`);
    }
    return {scheme: "bls12381", keystore: keystore as Record<string, unknown>, password};
  });
}

/**
 * Keystores with one password file each, as lodestar's `--keystoresDir` / `--secretsDir`.
 * The password file of a keystore is looked up in `secretsDir` under these names, first hit wins:
 * `<pubkey>/voting-keystore.json` → `<pubkey>` (lodestar, Nimbus);
 * `<name>.json` → `<name>.txt`, then `<name>` (Teku, Web3Signer).
 */
export function readKeystoresDir(keystoresDir: string, secretsDir: string): KeyPayload[] {
  const files = findKeystoreFiles([keystoresDir]);
  return files.flatMap((file) => {
    const name = path.basename(file, ".json");
    const parent = path.basename(path.dirname(file));
    const candidates = [parent, `${name}.txt`, name].map((candidate) => path.join(secretsDir, candidate));
    const passwordFile = candidates.find((candidate) => fs.statSync(candidate, {throwIfNoEntry: false})?.isFile());
    if (passwordFile === undefined) throw new Error(`No password file in ${secretsDir} for keystore ${file}`);
    return readKeystoreFiles([file], readPasswordFile(passwordFile));
  });
}

/**
 * Read ERC-8519 `leanxmss` keystores (`0x<80-hex>.json` or `<pubkey>/voting-keystore.json`)
 * and their per-key password files from `secretsDir`.
 */
export function readPqKeystoresDir(
  keystoresDir: string,
  secretsDir: string,
  opts: {xmssLeaves: XmssKeyRange; vrfSlots: XmssKeyRange; xmssCacheUrl?: string; vrfStateUrl?: string}
): LeanXmssKeyPayload[] {
  const files = findKeystoreFiles([keystoresDir]);
  return files.map((file): LeanXmssKeyPayload => {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      throw new Error(`PQ keystore ${file} is not readable JSON: ${(e as Error).message}`);
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error(`PQ keystore ${file} must be a JSON object`);
    }
    const keystoreObj = raw as Record<string, unknown>;
    const {keystore, xmssPubkey} = parseErc8519Keystore(keystoreObj);
    const pubkeyHex = toHex(xmssPubkey).toLowerCase();
    const name = path.basename(file, ".json");
    const parent = path.basename(path.dirname(file));
    const candidates = [
      `${pubkeyHex}.txt`,
      pubkeyHex,
      `${name}.txt`,
      name,
      parent,
    ].map((candidate) => path.join(secretsDir, candidate));
    const passwordFile = candidates.find((candidate) => fs.statSync(candidate, {throwIfNoEntry: false})?.isFile());
    if (passwordFile === undefined) throw new Error(`No password file in ${secretsDir} for PQ keystore ${file}`);
    const account = parseErc8517AccountIndex(keystore.path);
    return {
      scheme: "leanxmss",
      keystore: keystoreObj,
      password: readPasswordFile(passwordFile),
      xmssLeaves: opts.xmssLeaves,
      vrfSlots: opts.vrfSlots,
      ...(account !== undefined && {account}),
      ...(opts.xmssCacheUrl !== undefined && {xmssCacheUrl: opts.xmssCacheUrl}),
      ...(opts.vrfStateUrl !== undefined && {vrfStateUrl: opts.vrfStateUrl}),
    };
  });
}

/** As lodestar's `readPassphraseFile`: trailing newlines are dropped, more than one line is refused */
export function readPasswordFile(file: string): string {
  const password = fs.readFileSync(file, "utf8").replace(/[\r\n]+$/, "");
  if (password === "") throw new Error(`Password file ${file} is empty`);
  if (password.includes("\n")) throw new Error(`Password file ${file} contains multiple lines`);
  return password;
}

function collectFiles(p: string, out: string[]): void {
  const stat = fs.statSync(p);
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(p)) collectFiles(path.join(p, entry), out);
  } else if (stat.isFile()) {
    out.push(p);
  }
}
