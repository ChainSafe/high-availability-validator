import fs from "node:fs";
import path from "node:path";
import {Keystore} from "@chainsafe/bls-keystore";
import {KeyMaterial, KeyScheme} from "@lodestar/signer";
import {fromHex} from "@lodestar/utils";
import {KeyPayload} from "./bundle/types.js";

const SECRET_KEY_BYTES = 32;

/**
 * Turn payload keys into secret keys (06 boot step 6). Keystores are decrypted one at a time:
 * each scrypt run needs ~256 MiB. The caller zeroes `secretKey` after `signer.addKey`.
 * Error messages name the key by index only.
 */
export async function resolveKeys(keys: KeyPayload[]): Promise<KeyMaterial[]> {
  const resolved: KeyMaterial[] = [];
  for (const [i, key] of keys.entries()) {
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
  return resolved;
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
