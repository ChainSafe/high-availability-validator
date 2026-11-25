import {execFileSync} from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import {afterEach, describe, expect, it, vi} from "vitest";
import {NonePlatform} from "../../../src/platform/none.js";
import {createKmsProbe} from "../../../src/probe/kms.js";
import {makeTlsFixture} from "../../utils/node.js";

describe("probe KMS recipient", () => {
  afterEach(() => vi.restoreAllMocks());

  it("attests the in-enclave public key and returns only a digest of released material", async () => {
    const fixture = makeTlsFixture();
    try {
      const privateKey = crypto.createPrivateKey(fixture.key);
      const publicKey = crypto.createPublicKey(privateKey);
      vi.spyOn(crypto, "generateKeyPairSync").mockReturnValue({privateKey, publicKey});
      const platform = new NonePlatform();
      const attest = vi.spyOn(platform, "attest").mockResolvedValue({format: "test", data: Buffer.from("attestation")});
      const probe = createKmsProbe(platform);
      const nonce = Buffer.from("nonce");
      expect(await probe.recipient(nonce)).toEqual({
        ok: true,
        format: "test",
        document: Buffer.from("attestation").toString("base64"),
      });
      expect(attest).toHaveBeenCalledWith({nonce, publicKey: publicKey.export({type: "spki", format: "der"})});
      const material = Buffer.from("qualification-only material");
      const ciphertext = execFileSync(
        "openssl",
        ["cms", "-encrypt", "-binary", "-aes-256-cbc", "-outform", "DER", `${fixture.dir}/cert.pem`],
        {input: material}
      );
      expect(await probe.decrypt(ciphertext)).toEqual({
        ok: true,
        bytes: material.length,
        sha256: crypto.createHash("sha256").update(material).digest("hex"),
      });
      await expect(probe.decrypt(ciphertext)).rejects.toThrow("No current recipient");
    } finally {
      fs.rmSync(fixture.dir, {recursive: true, force: true});
    }
  });

  it("cannot decrypt without a recipient", async () => {
    await expect(createKmsProbe(new NonePlatform()).decrypt(Buffer.from("invalid"))).rejects.toThrow(
      "No current recipient"
    );
  });
});
