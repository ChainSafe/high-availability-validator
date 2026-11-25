import {createPrivateKey, generateKeyPairSync} from "node:crypto";
import {describe, expect, it} from "vitest";
import {
  MAX_ENVELOPE_BYTES,
  describeEnvelopeStructure,
  openRecipientEnvelope,
  parseRecipientEnvelope,
} from "../../../src/bundle/cms.js";
import {
  AWS_KMS_RESPONSES,
  DATA_KEY,
  LIVE_KMS_RESPONSE,
  OPENSSL_ENVELOPES,
  OPENSSL_REFUSED,
  OTHER_PRIVATE_KEY_PEM,
  RECIPIENT_PRIVATE_KEY_PEM,
} from "../../fixtures/kmsEnvelopes.js";
import {encodeKmsEnvelope} from "../../utils/cms.js";

const recipientKey = createPrivateKey(RECIPIENT_PRIVATE_KEY_PEM);
const stream = OPENSSL_ENVELOPES[0].envelope;
const definite = OPENSSL_ENVELOPES[1].envelope;

/** Index of the first occurrence of `needle`, which must exist */
function find(haystack: Uint8Array, needle: string): number {
  const index = Buffer.from(haystack).indexOf(Buffer.from(needle, "hex"));
  expect(index).toBeGreaterThan(0);
  return index;
}

function withByte(bytes: Uint8Array, index: number, value: number): Uint8Array {
  const copy = Uint8Array.from(bytes);
  copy[index] = value;
  return copy;
}

describe("the answer of AWS KMS to a Nitro enclave, recorded from the service", () => {
  it("decrypts to the value that was encrypted", () => {
    const privateKey = createPrivateKey(LIVE_KMS_RESPONSE.recipientPrivateKeyPem);
    const plaintext = openRecipientEnvelope(LIVE_KMS_RESPONSE.envelope, privateKey);
    expect(Buffer.from(plaintext)).toEqual(LIVE_KMS_RESPONSE.plaintext);
  });

  it("is refused when cut short or followed by more bytes", () => {
    const {envelope} = LIVE_KMS_RESPONSE;
    expect(() => parseRecipientEnvelope(envelope.subarray(0, envelope.length - 1))).toThrow();
    expect(() => parseRecipientEnvelope(Buffer.concat([envelope, Buffer.from([0])]))).toThrow();
  });
});

describe("parseRecipientEnvelope", () => {
  describe("responses from AWS KMS, kept in AWS's own tests", () => {
    it.each(AWS_KMS_RESPONSES)("extracts what AWS's parser extracts: $name", (vector) => {
      const parsed = parseRecipientEnvelope(vector.envelope);
      expect(Buffer.from(parsed.encryptedKey)).toEqual(Buffer.from(vector.encryptedKey));
      expect(Buffer.from(parsed.iv)).toEqual(Buffer.from(vector.iv));
      expect(Buffer.from(parsed.ciphertext)).toEqual(Buffer.from(vector.ciphertext));
    });

    it("refuses every truncation of them", () => {
      for (const {envelope} of AWS_KMS_RESPONSES) {
        for (let length = 0; length < envelope.length; length++) {
          expect(() => parseRecipientEnvelope(envelope.subarray(0, length))).toThrow("KMS recipient envelope");
        }
      }
    });

    it("refuses bytes after the end", () => {
      for (const {envelope} of AWS_KMS_RESPONSES) {
        for (const extra of [[0], [0, 0], [0x30, 0]]) {
          expect(() => parseRecipientEnvelope(Uint8Array.from([...envelope, ...extra]))).toThrow(
            /bytes after its end|unexpected data/
          );
        }
      }
    });

    it("refuses any single changed byte of the structure", () => {
      // Everything outside the four free-form values: key identifier, encrypted key, IV, content
      const {envelope, encryptedKey, iv, ciphertext} = AWS_KMS_RESPONSES[0];
      const free = new Set<number>();
      for (const value of [encryptedKey, iv, ciphertext]) {
        const start = Buffer.from(envelope).indexOf(Buffer.from(value));
        for (let i = start; i < start + value.length; i++) free.add(i);
      }
      // The key identifier: 32 bytes after its two-byte header at offset 31
      for (let i = 33; i < 33 + 32; i++) free.add(i);

      for (let index = 0; index < envelope.length; index++) {
        if (free.has(index)) continue;
        for (const flip of [0x01, 0x80]) {
          expect(
            () => parseRecipientEnvelope(withByte(envelope, index, envelope[index] ^ flip)),
            `byte ${index}`
          ).toThrow("KMS recipient envelope");
        }
      }
    });
  });

  describe("messages made by OpenSSL", () => {
    it.each(OPENSSL_ENVELOPES)("parses and decrypts: $name", ({envelope}) => {
      const plaintext = openRecipientEnvelope(envelope, recipientKey);
      expect(Buffer.from(plaintext)).toEqual(Buffer.from(DATA_KEY));
    });

    it("joins content that arrives in pieces", () => {
      // OpenSSL's streaming output splits 48 bytes into 32 and 16
      expect(parseRecipientEnvelope(stream).ciphertext).toHaveLength(48);
      expect(describeEnvelopeStructure(stream)).toMatch(/a0\/open \d+:04\/32 \d+:04\/16 \d+:end/);
    });

    it.each(OPENSSL_REFUSED)("refuses a message where $description", ({envelope}) => {
      expect(() => parseRecipientEnvelope(envelope)).toThrow("KMS recipient envelope");
      expect(() => openRecipientEnvelope(envelope, recipientKey)).toThrow("KMS recipient envelope");
    });

    it("refuses every truncation", () => {
      for (const envelope of [stream, definite]) {
        for (let length = 0; length < envelope.length; length++) {
          expect(() => parseRecipientEnvelope(envelope.subarray(0, length))).toThrow("KMS recipient envelope");
        }
      }
    });

    it("refuses bytes after the end", () => {
      for (const envelope of [stream, definite]) {
        expect(() => parseRecipientEnvelope(Uint8Array.from([...envelope, 0]))).toThrow("bytes after its end");
        expect(() => parseRecipientEnvelope(Uint8Array.from([...envelope, 0, 0]))).toThrow("bytes after its end");
      }
    });

    it("refuses another object identifier in each of the six places", () => {
      const oids = [
        "2a864886f70d010703", // enveloped data
        "2a864886f70d010107", // RSA-OAEP
        "608648016503040201", // SHA-256, as the OAEP hash
        "2a864886f70d010108", // MGF1
        "2a864886f70d010701", // data
        "60864801650304012a", // AES-256-CBC
      ];
      for (const oid of oids) {
        const index = find(stream, oid);
        // The last byte of the identifier: another member of the same family
        const changed = withByte(stream, index + 8, stream[index + 8] ^ 0x01);
        expect(() => parseRecipientEnvelope(changed), oid).toThrow(/has a different/);
      }
      // SHA-256 appears a second time, inside MGF1
      const second = Buffer.from(stream).lastIndexOf(Buffer.from("608648016503040201", "hex"));
      expect(() => parseRecipientEnvelope(withByte(stream, second + 8, 0x02))).toThrow("different hash algorithm");
    });

    it("refuses another version", () => {
      // EnvelopedData.version is the first INTEGER, the recipient's version the second
      const first = find(stream, "020102");
      expect(() => parseRecipientEnvelope(withByte(stream, first + 2, 0))).toThrow("different version");
      const second = Buffer.from(stream).indexOf(Buffer.from("020102", "hex"), first + 3);
      expect(() => parseRecipientEnvelope(withByte(stream, second + 2, 0))).toThrow("different recipient version");
    });

    it("refuses to decrypt with a key the message was not encrypted to", () => {
      const other = createPrivateKey(OTHER_PRIVATE_KEY_PEM);
      expect(() => openRecipientEnvelope(stream, other)).toThrow("not encrypted to this signer's key");
    });

    it("refuses a key of another size before trying it", () => {
      const {privateKey} = generateKeyPairSync("rsa", {modulusLength: 3072});
      expect(() => openRecipientEnvelope(stream, privateKey)).toThrow("RSA key of 2048 bits, not ours");
      const ec = generateKeyPairSync("ec", {namedCurve: "P-256"}).privateKey;
      expect(() => openRecipientEnvelope(stream, ec)).toThrow("needs an RSA private key");
    });

    it("refuses modified content", () => {
      // The last block decides the padding: change it and the padding no longer checks out,
      // except for the few values that happen to form another valid padding
      const {ciphertext} = parseRecipientEnvelope(definite);
      const start = Buffer.from(definite).indexOf(Buffer.from(ciphertext));
      let refused = 0;
      for (let value = 0; value < 256; value++) {
        const changed = withByte(definite, start + ciphertext.length - 1, value);
        try {
          const plaintext = openRecipientEnvelope(changed, recipientKey);
          // Wrong plaintext is caught by the caller: the data key no longer opens the bundle
          if (value !== definite[start + ciphertext.length - 1]) {
            expect(Buffer.from(plaintext)).not.toEqual(Buffer.from(DATA_KEY));
          }
        } catch (e) {
          expect((e as Error).message).toBe("KMS recipient envelope content does not decrypt");
          refused++;
        }
      }
      expect(refused).toBeGreaterThan(240);
    });
  });

  describe("encodings neither KMS nor OpenSSL produces", () => {
    it("refuses an empty and an oversized input", () => {
      expect(() => parseRecipientEnvelope(new Uint8Array(0))).toThrow("is empty");
      expect(() => parseRecipientEnvelope(new Uint8Array(MAX_ENVELOPE_BYTES + 1))).toThrow("more than the 6144");
    });

    it("refuses a length written with more bytes than needed", () => {
      // The outer sequence of the DER form is `30 82 01 df`: a correct two-byte length. Turn the
      // 13-byte hash algorithm sequence `30 0b` into the over-long `30 81 0b`.
      const index = find(definite, "300b0609608648016503040201");
      const overLong = Uint8Array.from([
        ...definite.subarray(0, index),
        0x30,
        0x81,
        0x0b,
        ...definite.subarray(index + 2),
      ]);
      expect(() => parseRecipientEnvelope(overLong)).toThrow(/over-long length|running past|unexpected/);
    });

    it("refuses an open-ended length where the structure has none", () => {
      // The recipient set: `31 82 xx xx` becomes `31 80 ...`
      const index = find(stream, "3182");
      expect(() => parseRecipientEnvelope(withByte(stream, index + 1, 0x80))).toThrow("open-ended length");
    });

    it("refuses an open-ended byte string", () => {
      // The initialisation vector `04 10` as `04 80`
      const index = find(stream, "60864801650304012a") + 9;
      expect(stream[index]).toBe(0x04);
      expect(() => parseRecipientEnvelope(withByte(stream, index + 1, 0x80))).toThrow("open-ended length");
    });

    it("refuses an inner length that runs past its container", () => {
      const index = find(definite, "300b0609608648016503040201");
      expect(() => parseRecipientEnvelope(withByte(definite, index + 1, 0x7f))).toThrow("running past its container");
    });

    it("refuses content that is not a whole number of AES blocks", () => {
      const {publicKey} = generateKeyPairSync("rsa", {modulusLength: 2048});
      const envelope = encodeKmsEnvelope(publicKey, DATA_KEY, {truncateContent: 1});
      expect(() => parseRecipientEnvelope(envelope)).toThrow("not a whole number of AES blocks");
    });

    it("refuses content in more pieces than allowed", () => {
      const {publicKey} = generateKeyPairSync("rsa", {modulusLength: 2048});
      const envelope = encodeKmsEnvelope(publicKey, new Uint8Array(300), {pieceBytes: 16});
      expect(() => parseRecipientEnvelope(envelope)).toThrow("too many content pieces");
    });

    it("refuses an OAEP label, an originator and unprotected attributes", () => {
      const {publicKey} = generateKeyPairSync("rsa", {modulusLength: 2048});
      for (const extra of ["oaepLabel", "originatorInfo", "unprotectedAttributes"] as const) {
        const envelope = encodeKmsEnvelope(publicKey, DATA_KEY, {extra});
        expect(() => parseRecipientEnvelope(envelope), extra).toThrow("KMS recipient envelope");
      }
    });
  });

  describe("a message in KMS's exact form, made by the test encoder", () => {
    const {publicKey, privateKey} = generateKeyPairSync("rsa", {modulusLength: 2048});

    it("has the element layout of the AWS vectors", () => {
      // Same outline, element for element: only the offsets of nothing and the values differ
      const outline = (bytes: Uint8Array): string =>
        describeEnvelopeStructure(bytes)
          .replace(/^\d+ bytes: /, "")
          .replace(/=\w+/g, "");
      expect(outline(encodeKmsEnvelope(publicKey, DATA_KEY))).toBe(outline(AWS_KMS_RESPONSES[0].envelope));
      // The second vector holds 16 bytes of content: a plaintext shorter than one block
      expect(outline(encodeKmsEnvelope(publicKey, new Uint8Array(8), {content: "primitive"}))).toBe(
        outline(AWS_KMS_RESPONSES[1].envelope)
      );
    });

    it.each(["constructed", "primitive"] as const)("decrypts with the content %s", (content) => {
      const envelope = encodeKmsEnvelope(publicKey, DATA_KEY, {content});
      expect(Buffer.from(openRecipientEnvelope(envelope, privateKey))).toEqual(Buffer.from(DATA_KEY));
    });
  });
});

describe("describeEnvelopeStructure", () => {
  it("lists the elements without any key material or ciphertext", () => {
    const vector = AWS_KMS_RESPONSES[0];
    const outline = describeEnvelopeStructure(vector.envelope);
    expect(outline).toContain("493 bytes: 0:30/open 2:06/9=2a864886f70d010703 13:a0/open 15:30/open 17:02/1=02");
    expect(outline).toContain("127:04/256");
    expect(outline).toContain("433:04/48");
    for (const secret of [vector.encryptedKey, vector.iv, vector.ciphertext]) {
      expect(outline).not.toContain(Buffer.from(secret).toString("hex").slice(0, 8));
    }
  });

  it("stops quietly on input it cannot follow", () => {
    expect(describeEnvelopeStructure(new Uint8Array(0))).toBe("0 bytes: ");
    expect(describeEnvelopeStructure(Uint8Array.of(0x30))).toBe("1 bytes:  ...");
    expect(describeEnvelopeStructure(Uint8Array.of(0x04, 0x84, 1, 2, 3, 4))).toBe("6 bytes:  ...");
    expect(describeEnvelopeStructure(Uint8Array.of(0x04, 0x05, 1))).toBe("3 bytes:  ...");
    // Deeper than any real message: bounded, no recursion
    const deep = new Uint8Array(4000).fill(0x30).map((v, i) => (i % 2 === 0 ? v : 0x80));
    expect(describeEnvelopeStructure(deep).split(" ").length).toBeLessThan(80);
  });
});
