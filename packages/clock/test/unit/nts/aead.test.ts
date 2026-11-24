import crypto from "node:crypto";
import {describe, expect, it} from "vitest";
import {AEAD_AES_SIV_CMAC_256, assertAesSivCmac256, sivDecrypt, sivEncrypt} from "../../../src/nts/aead.js";

const hex = (text: string): Buffer => Buffer.from(text.replace(/\s/g, ""), "hex");

// An independent RFC 5297 for comparison only: S2V and CMAC (RFC 4493) written out on single
// AES blocks. Production code never runs this; it calls OpenSSL's AES-SIV.

function double(block: Buffer): Buffer {
  const out = Buffer.alloc(16);
  let carry = 0;
  for (let i = 15; i >= 0; i--) {
    out[i] = ((block[i] << 1) | carry) & 0xff;
    carry = block[i] >> 7;
  }
  if (carry === 1) out[15] ^= 0x87;
  return out;
}

function xor(a: Buffer, b: Buffer): Buffer {
  const out = Buffer.from(a);
  for (let i = 0; i < b.length; i++) out[i] ^= b[i];
  return out;
}

function aesBlock(key: Buffer, block: Buffer): Buffer {
  const cipher = crypto.createCipheriv("aes-128-ecb", key, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(block), cipher.final()]);
}

function cmac(key: Buffer, message: Buffer): Buffer {
  const k1 = double(aesBlock(key, Buffer.alloc(16)));
  const k2 = double(k1);
  const blocks = Math.max(1, Math.ceil(message.length / 16));
  let last: Buffer;
  if (message.length > 0 && message.length % 16 === 0) {
    last = xor(message.subarray((blocks - 1) * 16), k1);
  } else {
    const padded = Buffer.alloc(16);
    message.copy(padded, 0, (blocks - 1) * 16);
    padded[message.length - (blocks - 1) * 16] = 0x80;
    last = xor(padded, k2);
  }
  let state: Buffer = Buffer.alloc(16);
  for (let i = 0; i < blocks - 1; i++) state = aesBlock(key, xor(state, message.subarray(i * 16, i * 16 + 16)));
  return aesBlock(key, xor(state, last));
}

function s2v(key: Buffer, strings: Buffer[]): Buffer {
  let d = cmac(key, Buffer.alloc(16));
  for (const string of strings.slice(0, -1)) d = xor(double(d), cmac(key, string));
  const final = strings.at(-1) as Buffer;
  if (final.length >= 16) {
    const t = Buffer.from(final);
    for (let i = 0; i < 16; i++) t[final.length - 16 + i] ^= d[i];
    return cmac(key, t);
  }
  const padded = Buffer.alloc(16);
  final.copy(padded);
  padded[final.length] = 0x80;
  return cmac(key, xor(double(d), padded));
}

function referenceEncrypt(key: Buffer, components: Buffer[], plaintext: Buffer): Buffer {
  const v = s2v(key.subarray(0, 16), [...components, plaintext]);
  const counter = Buffer.from(v);
  counter[8] &= 0x7f;
  counter[12] &= 0x7f;
  const ctr = crypto.createCipheriv("aes-128-ctr", key.subarray(16), counter);
  return Buffer.concat([v, ctr.update(plaintext), ctr.final()]);
}

describe("AEAD_AES_SIV_CMAC_256", () => {
  it("has the IANA number RFC 8915 names", () => {
    expect(AEAD_AES_SIV_CMAC_256).toBe(15);
  });

  it("passes its self-test on this runtime", () => {
    expect(() => assertAesSivCmac256()).not.toThrow();
  });

  it("the reference used below reproduces RFC 5297 A.1 and A.2", () => {
    expect(
      referenceEncrypt(
        hex("fffefdfc fbfaf9f8 f7f6f5f4 f3f2f1f0 f0f1f2f3 f4f5f6f7 f8f9fafb fcfdfeff"),
        [hex("10111213 14151617 18191a1b 1c1d1e1f 20212223 24252627")],
        hex("11223344 55667788 99aabbcc ddee")
      ).toString("hex")
    ).toBe("85632d07c6e8f37f950acd320a2ecc9340c02b9690c4dc04daef7f6afe5c");
    expect(
      referenceEncrypt(
        hex("7f7e7d7c 7b7a7978 77767574 73727170 40414243 44454647 48494a4b 4c4d4e4f"),
        [
          hex("00112233 44556677 8899aabb ccddeeff deaddada deaddada ffeeddcc bbaa9988 77665544 33221100"),
          hex("10203040 50607080 90a0"),
          hex("09f91102 9d74e35b d84156c5 635688c0"),
        ],
        hex(`74686973 20697320 736f6d65 20706c61 696e7465 78742074 6f20656e 63727970
             74207573 696e6720 5349562d 414553`)
      ).toString("hex")
    ).toBe(
      "7bdb6e3b432667eb06f4d14bff2fbd0f" +
        "cb900f2fddbe404326601965c889bf17dba77ceb094fa663b7a3f748ba8af829ea64ad544a272e9c485b62a3fd5c0d"
    );
  });

  it("OpenSSL's AES-SIV equals the reference, including empty plaintext and empty associated data", () => {
    for (let i = 0; i < 2000; i++) {
      const key = crypto.randomBytes(32);
      const associatedData = crypto.randomBytes(i % 7 === 0 ? 0 : (i * 13) % 300);
      const nonce = crypto.randomBytes(1 + (i % 40));
      const plaintext = crypto.randomBytes(i % 3 === 0 ? 0 : (i * 11) % 500);
      const output = sivEncrypt(key, associatedData, nonce, plaintext);
      expect(output.equals(referenceEncrypt(key, [associatedData, nonce], plaintext))).toBe(true);
      expect(sivDecrypt(key, associatedData, nonce, output).equals(plaintext)).toBe(true);
    }
  });

  it("refuses any modified input", () => {
    const key = crypto.randomBytes(32);
    const associatedData = crypto.randomBytes(48);
    const nonce = crypto.randomBytes(16);
    for (const plaintext of [Buffer.alloc(0), crypto.randomBytes(1), crypto.randomBytes(104)]) {
      const output = sivEncrypt(key, associatedData, nonce, plaintext);
      for (let bit = 0; bit < output.length * 8; bit++) {
        const modified = Buffer.from(output);
        modified[bit >> 3] ^= 1 << (bit & 7);
        expect(() => sivDecrypt(key, associatedData, nonce, modified)).toThrow("AEAD authentication failed");
      }
      for (const [ad, n, k] of [
        [xorFirst(associatedData), nonce, key],
        [associatedData, xorFirst(nonce), key],
        [associatedData, nonce, xorFirst(key)],
        [associatedData.subarray(1), nonce, key],
        [Buffer.concat([associatedData, nonce.subarray(0, 1)]), nonce.subarray(1), key],
        [Buffer.alloc(0), nonce, key],
      ]) {
        expect(() => sivDecrypt(k, ad, n, output)).toThrow("AEAD authentication failed");
      }
      expect(() => sivDecrypt(key, associatedData, nonce, output.subarray(0, output.length - 1))).toThrow();
    }
  });

  it("rejects keys and nonces of the wrong size", () => {
    expect(() => sivEncrypt(Buffer.alloc(16), Buffer.alloc(1), Buffer.alloc(16), Buffer.alloc(0))).toThrow("32 bytes");
    expect(() => sivEncrypt(Buffer.alloc(64), Buffer.alloc(1), Buffer.alloc(16), Buffer.alloc(0))).toThrow("32 bytes");
    expect(() => sivEncrypt(Buffer.alloc(32), Buffer.alloc(1), Buffer.alloc(0), Buffer.alloc(0))).toThrow("nonce");
    expect(() => sivDecrypt(Buffer.alloc(32), Buffer.alloc(1), Buffer.alloc(16), Buffer.alloc(15))).toThrow("shorter");
  });
});

function xorFirst(bytes: Buffer): Buffer {
  const out = Buffer.from(bytes);
  out[0] ^= 1;
  return out;
}
