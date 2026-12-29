import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {afterAll, beforeAll, describe, expect, it} from "vitest";
import {Keystore} from "@chainsafe/bls-keystore";
import {SecretKey} from "@chainsafe/blst";
import {toHex} from "@lodestar/utils";
import {findKeystoreFiles, readKeystoreFiles, readPasswordFile, resolveKeys} from "../../src/keys.js";

describe("keys", () => {
  const secretKey = SecretKey.fromKeygen(new Uint8Array(32).fill(7));
  let dir: string;
  let keystore: Record<string, unknown>;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-signer-keys-"));
    // Low-cost pbkdf2 keeps the test fast; the format is the same
    const created = await Keystore.create("pass", secretKey.toBytes(), secretKey.toPublicKey().toBytes(), "", null, {
      function: "pbkdf2",
      params: {dklen: 32, c: 16, prf: "hmac-sha256", salt: "00".repeat(32)},
    });
    keystore = created.toObject() as unknown as Record<string, unknown>;
    fs.mkdirSync(path.join(dir, "nested"));
    fs.writeFileSync(path.join(dir, "nested", "keystore-m_12381_3600_0_0_0.json"), JSON.stringify(keystore));
    fs.writeFileSync(path.join(dir, "deposit_data-1700000000.json"), "[]");
    fs.writeFileSync(path.join(dir, "notes.txt"), "x");
    fs.writeFileSync(path.join(dir, "password.txt"), "pass\n");
  });

  afterAll(() => fs.rmSync(dir, {recursive: true, force: true}));

  it("finds keystores recursively and skips deposit data and other files", () => {
    expect(findKeystoreFiles([dir])).toEqual([path.join(dir, "nested", "keystore-m_12381_3600_0_0_0.json")]);
  });

  it("decrypts a keystore from files", async () => {
    const payloadKeys = readKeystoreFiles(findKeystoreFiles([dir]), readPasswordFile(path.join(dir, "password.txt")));
    const [key] = await resolveKeys(payloadKeys);
    if (key.scheme !== "bls12381") throw new Error("expected bls12381 key");
    expect(toHex(key.secretKey)).toBe(toHex(secretKey.toBytes()));
  });

  it("resolves a raw secret key", async () => {
    const [key] = await resolveKeys([{scheme: "bls12381", secretKey: toHex(secretKey.toBytes())}]);
    if (key.scheme !== "bls12381") throw new Error("expected bls12381 key");
    expect(toHex(key.secretKey)).toBe(toHex(secretKey.toBytes()));
  });

  it("reports a wrong password by key index, without the password", async () => {
    await expect(resolveKeys([{scheme: "bls12381", keystore, password: "hunter2"}])).rejects.toThrow(
      /^Key 0: keystore decryption failed: (?!.*hunter2)/
    );
  });

  it("rejects an empty or multi-line password file", () => {
    fs.writeFileSync(path.join(dir, "empty.txt"), "\n");
    fs.writeFileSync(path.join(dir, "multi.txt"), "a\nb\n");
    expect(() => readPasswordFile(path.join(dir, "empty.txt"))).toThrow("is empty");
    expect(() => readPasswordFile(path.join(dir, "multi.txt"))).toThrow("multiple lines");
  });
});
