import {spawn} from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {TeePlatform} from "../../src/platform/interface.js";

/** Test-only recipient. Its private key and released plaintext never leave this process. */
export function createKmsProbe(platform: TeePlatform): {
  recipient(nonce: Uint8Array | undefined): Promise<unknown>;
  decrypt(ciphertext: Buffer): Promise<unknown>;
} {
  let privateKey: crypto.KeyObject | undefined;
  let expires = 0;
  let busy = false;
  return {
    async recipient(nonce) {
      if (busy) throw new Error("Recipient request already in progress");
      busy = true;
      try {
        // This endpoint is confined to the diagnostic probe, never the signer.
        const pair = crypto.generateKeyPairSync("rsa", {modulusLength: 2048});
        privateKey = pair.privateKey;
        expires = Date.now() + 5 * 60_000;
        const publicKey = pair.publicKey.export({format: "der", type: "spki"});
        const evidence = await platform.attest({nonce, publicKey});
        return {ok: true, format: evidence.format, document: Buffer.from(evidence.data).toString("base64")};
      } catch (e) {
        privateKey = undefined;
        throw e;
      } finally {
        busy = false;
      }
    },
    async decrypt(ciphertext) {
      if (busy || !privateKey || Date.now() > expires) throw new Error("No current recipient");
      if (ciphertext.length === 0 || ciphertext.length > 64 * 1024) throw new Error("Invalid CMS size");
      busy = true;
      const pem = Buffer.from(privateKey.export({format: "pem", type: "pkcs8"}));
      privateKey = undefined;
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), "probe-recipient-"));
      try {
        // Linux cannot reopen Node's socket-backed extra stdio pipe through /dev/fd/3.
        // This file exists only in the enclave's tmpfs, mode 0600, and is removed below.
        const keyPath = path.join(directory, "key.pem");
        fs.writeFileSync(keyPath, pem, {mode: 0o600});
        const plaintext = await new Promise<Buffer>((resolve, reject) => {
          const child = spawn("openssl", ["cms", "-decrypt", "-binary", "-inform", "DER", "-inkey", keyPath], {
            stdio: ["pipe", "pipe", "pipe"],
          });
          const chunks: Buffer[] = [];
          let bytes = 0;
          const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
          child.on("error", reject);
          child.stdin.on("error", () => {});
          child.stdout.on("data", (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > 1024) child.kill("SIGKILL");
            else chunks.push(chunk);
          });
          // Drain stderr but never include ciphertext, keys or plaintext in diagnostics.
          child.stderr.resume();
          child.once("close", (code) => {
            clearTimeout(timer);
            if (code !== 0 || bytes > 1024) reject(new Error(`CMS decryption failed (exit ${code})`));
            else resolve(Buffer.concat(chunks));
          });
          child.stdin.end(ciphertext);
        });
        const result = {
          ok: true,
          bytes: plaintext.length,
          sha256: crypto.createHash("sha256").update(plaintext).digest("hex"),
        };
        plaintext.fill(0);
        return result;
      } finally {
        pem.fill(0);
        fs.rmSync(directory, {recursive: true, force: true});
        busy = false;
      }
    },
  };
}
