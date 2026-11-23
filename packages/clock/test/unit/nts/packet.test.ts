import crypto from "node:crypto";
import {describe, expect, it} from "vitest";
import {sivDecrypt, sivEncrypt} from "../../../src/nts/aead.js";
import {
  EF_NTS_AUTHENTICATOR,
  EF_NTS_COOKIE,
  EF_NTS_COOKIE_PLACEHOLDER,
  EF_UNIQUE_IDENTIFIER,
  MAX_REQUEST_BYTES,
  NTP_UNIX_EPOCH_OFFSET_S,
  buildNtsRequest,
  encodeExtensionField,
  maxPlaceholders,
  ntpTimestampToUnixMs,
  parseNtsReply,
} from "../../../src/nts/packet.js";

const c2sKey = crypto.randomBytes(32);
const s2cKey = crypto.randomBytes(32);
const uniqueId = crypto.randomBytes(32);
const transmitTimestamp = crypto.randomBytes(8);
const nonce = crypto.randomBytes(16);

function request(cookieBytes: number, placeholders: number): Buffer {
  return buildNtsRequest({
    c2sKey,
    cookie: Buffer.alloc(cookieBytes, 0xc0),
    placeholders,
    uniqueId,
    transmitTimestamp,
    nonce,
  });
}

function fields(packet: Buffer): {type: number; length: number; offset: number; body: Buffer}[] {
  const out = [];
  let offset = 48;
  while (offset < packet.length) {
    const length = packet.readUInt16BE(offset + 2);
    out.push({type: packet.readUInt16BE(offset), length, offset, body: packet.subarray(offset + 4, offset + length)});
    offset += length;
  }
  expect(offset).toBe(packet.length);
  return out;
}

function reply(opts: {uid?: Buffer; origin?: Buffer; key?: Buffer; plaintext?: Buffer; stratum?: number} = {}): Buffer {
  const header = Buffer.alloc(48);
  header[0] = (4 << 3) | 4;
  header[1] = opts.stratum ?? 2;
  header.set(opts.origin ?? transmitTimestamp, 24);
  header.writeUInt32BE(4_000_000_000, 40);
  const associatedData = Buffer.concat([header, encodeExtensionField(EF_UNIQUE_IDENTIFIER, opts.uid ?? uniqueId)]);
  const replyNonce = crypto.randomBytes(16);
  const ciphertext = sivEncrypt(opts.key ?? s2cKey, associatedData, replyNonce, opts.plaintext ?? Buffer.alloc(0));
  const body = Buffer.alloc(4 + 16 + ((ciphertext.length + 3) & ~3));
  body.writeUInt16BE(16, 0);
  body.writeUInt16BE(ciphertext.length, 2);
  body.set(replyNonce, 4);
  body.set(ciphertext, 20);
  return Buffer.concat([associatedData, encodeExtensionField(EF_NTS_AUTHENTICATOR, body)]);
}

const expected = {s2cKey, uniqueId, transmitTimestamp};

describe("NTS packets", () => {
  it("uses the field types of RFC 8915 and the epoch offset of RFC 5905", () => {
    expect([EF_UNIQUE_IDENTIFIER, EF_NTS_COOKIE, EF_NTS_COOKIE_PLACEHOLDER, EF_NTS_AUTHENTICATOR]).toEqual([
      0x0104, 0x0204, 0x0304, 0x0404,
    ]);
    expect(NTP_UNIX_EPOCH_OFFSET_S).toBe(2_208_988_800);
    expect(NTP_UNIX_EPOCH_OFFSET_S).toBe(-Date.UTC(1900, 0, 1) / 1000);
  });

  it("builds a request that leaks nothing but the random transmit timestamp", () => {
    const packet = request(100, 2);
    const header = packet.subarray(0, 48);
    // LI 0, VN 4, Mode 3
    expect(header[0]).toBe(0x23);
    expect(header.subarray(1, 40).equals(Buffer.alloc(39))).toBe(true);
    expect(header.subarray(40, 48).equals(transmitTimestamp)).toBe(true);

    const parsed = fields(packet);
    expect(parsed.map((field) => field.type)).toEqual([0x0104, 0x0204, 0x0304, 0x0304, 0x0404]);
    expect(parsed[0].body.equals(uniqueId)).toBe(true);
    expect(parsed[1].body.equals(Buffer.alloc(100, 0xc0))).toBe(true);
    // Placeholders: same body length as the cookie, all zero
    expect(parsed[2].body.equals(Buffer.alloc(100))).toBe(true);
    expect(parsed[3].length).toBe(parsed[1].length);
    expect(packet.length % 4).toBe(0);

    // Authenticator: nonce length, ciphertext length, nonce, then the tag of an empty plaintext
    const authenticator = parsed[4];
    expect(authenticator.length).toBe(40);
    expect(authenticator.body.readUInt16BE(0)).toBe(16);
    expect(authenticator.body.readUInt16BE(2)).toBe(16);
    expect(authenticator.body.subarray(4, 20).equals(nonce)).toBe(true);
    const plaintext = sivDecrypt(
      c2sKey,
      packet.subarray(0, authenticator.offset),
      nonce,
      authenticator.body.subarray(20, 36)
    );
    expect(plaintext).toHaveLength(0);
  });

  it("pads a cookie that is not a multiple of four, and its placeholders with it", () => {
    const parsed = fields(request(101, 1));
    expect(parsed[1].length).toBe(4 + 104);
    expect(parsed[1].body.subarray(0, 101).equals(Buffer.alloc(101, 0xc0))).toBe(true);
    expect(parsed[1].body.subarray(101).equals(Buffer.alloc(3))).toBe(true);
    expect(parsed[2].length).toBe(parsed[1].length);
    // A tiny cookie still makes a field of the minimum length
    expect(fields(request(1, 0))[1].length).toBe(16);
  });

  it("keeps every request below the size that fragments", () => {
    for (const cookieBytes of [1, 12, 13, 100, 104, 148, 149, 300, 512]) {
      const placeholders = maxPlaceholders(cookieBytes);
      expect(placeholders).toBeLessThanOrEqual(7);
      const packet = request(cookieBytes, placeholders);
      expect(packet.length).toBeLessThanOrEqual(MAX_REQUEST_BYTES);
      if (placeholders < 7) {
        expect(() => request(cookieBytes, placeholders + 1)).toThrow("placeholders");
      }
    }
    expect(maxPlaceholders(100)).toBe(7);
    expect(maxPlaceholders(512)).toBe(1);
  });

  it("rejects malformed request input", () => {
    const base = {c2sKey, cookie: Buffer.alloc(100), placeholders: 0, uniqueId, transmitTimestamp, nonce};
    expect(() => buildNtsRequest({...base, uniqueId: Buffer.alloc(31)})).toThrow("unique identifier");
    expect(() => buildNtsRequest({...base, transmitTimestamp: Buffer.alloc(4)})).toThrow("transmit timestamp");
    expect(() => buildNtsRequest({...base, nonce: Buffer.alloc(12)})).toThrow("nonce");
    expect(() => buildNtsRequest({...base, cookie: Buffer.alloc(0)})).toThrow("cookie");
    expect(() => buildNtsRequest({...base, cookie: Buffer.alloc(513)})).toThrow("cookie");
    expect(() => buildNtsRequest({...base, placeholders: 8})).toThrow("placeholders");
    expect(() => buildNtsRequest({...base, placeholders: -1})).toThrow("placeholders");
    expect(() => buildNtsRequest({...base, placeholders: 1.5})).toThrow("placeholders");
  });

  describe("parseNtsReply", () => {
    it("accepts an authentic reply and returns its encrypted cookies", () => {
      const cookies = Buffer.concat([
        encodeExtensionField(EF_NTS_COOKIE, Buffer.alloc(100, 1)),
        // Encrypted fields may be shorter than 16 octets
        Buffer.from([0x99, 0x99, 0x00, 0x04]),
        encodeExtensionField(EF_NTS_COOKIE, Buffer.alloc(100, 2)),
      ]);
      const parsed = parseNtsReply(reply({plaintext: cookies}), expected);
      expect(parsed.kind).toBe("time");
      if (parsed.kind !== "time") return;
      expect(parsed.cookies.map((cookie) => cookie[0])).toEqual([1, 2]);
      expect(parsed.header).toMatchObject({leap: 0, stratum: 2, transmitSeconds: 4_000_000_000});
    });

    it("works on a view into a larger buffer", () => {
      const packet = reply();
      const pool = Buffer.concat([Buffer.alloc(13, 0xee), packet, Buffer.alloc(7, 0xee)]);
      expect(parseNtsReply(new Uint8Array(pool.buffer, pool.byteOffset + 13, packet.length), expected).kind).toBe(
        "time"
      );
    });

    it.each<[string, () => Buffer, string]>([
      ["an empty datagram", () => Buffer.alloc(0), "not an NTP packet"],
      ["a bare header", () => Buffer.alloc(48), "no unique identifier"],
      ["a length that is not a multiple of four", () => Buffer.concat([reply(), Buffer.alloc(1)]), "not an NTP packet"],
      ["an oversized datagram", () => Buffer.alloc(4096), "not an NTP packet"],
      [
        "a field shorter than 16 octets",
        () => Buffer.concat([Buffer.alloc(48), Buffer.from([1, 4, 0, 8, 0, 0, 0, 0])]),
        "malformed extension fields",
      ],
      [
        "a field longer than the datagram",
        () => Buffer.concat([Buffer.alloc(48), Buffer.from([1, 4, 0, 64]), Buffer.alloc(28)]),
        "malformed extension fields",
      ],
      [
        "a field length of zero",
        () => Buffer.concat([Buffer.alloc(48), Buffer.alloc(32)]),
        "malformed extension fields",
      ],
      [
        "more fields than it will walk",
        () => Buffer.concat([Buffer.alloc(48), ...Array(40).fill(encodeExtensionField(0x9999, Buffer.alloc(12)))]),
        "malformed extension fields",
      ],
      ["another unique identifier", () => reply({uid: crypto.randomBytes(32)}), "unique identifier of another request"],
      [
        "a shorter unique identifier",
        () => reply({uid: uniqueId.subarray(0, 28)}),
        "unique identifier of another request",
      ],
      ["another key", () => reply({key: c2sKey}), "authentication failed"],
    ])("ignores %s", (_what, make, reason) => {
      expect(parseNtsReply(make(), expected)).toEqual({kind: "ignored", reason});
    });

    it("ignores two unique identifiers, and one that follows the authenticator", () => {
      const good = reply();
      const uid = encodeExtensionField(EF_UNIQUE_IDENTIFIER, uniqueId);
      const twice = Buffer.concat([good.subarray(0, 48), uid, good.subarray(48)]);
      expect(parseNtsReply(twice, expected)).toEqual({kind: "ignored", reason: "no unique identifier"});
      // An authenticator made for another identifier, with the right identifier appended after it
      const appended = Buffer.concat([reply({uid: crypto.randomBytes(32)}), uid]);
      expect(parseNtsReply(appended, expected)).toEqual({
        kind: "ignored",
        reason: "unique identifier of another request",
      });
    });

    it("ignores authenticators whose lengths do not fit", () => {
      const good = reply();
      const at = good.length - 40;
      for (const [nonceLength, ciphertextLength] of [
        [0, 16],
        [16, 15],
        [16, 20],
        [20, 16],
        [65535, 16],
        [16, 65535],
      ]) {
        const bad = Buffer.from(good);
        bad.writeUInt16BE(nonceLength, at + 4);
        bad.writeUInt16BE(ciphertextLength, at + 6);
        expect(parseNtsReply(bad, expected).kind).toBe("ignored");
      }
    });

    it("discards fields after the authenticator", () => {
      const trailing = encodeExtensionField(EF_NTS_COOKIE, Buffer.alloc(100, 9));
      const parsed = parseNtsReply(Buffer.concat([reply(), trailing]), expected);
      expect(parsed).toMatchObject({kind: "time", cookies: []});
    });

    it("reports kiss codes with their authenticity", () => {
      const authenticated = reply({stratum: 0});
      authenticated.write("RATE", 12, "latin1");
      // The reference ID is authenticated data: changing it breaks the tag
      expect(parseNtsReply(authenticated, expected).kind).toBe("ignored");

      const header = Buffer.alloc(48);
      header[0] = (3 << 6) | (4 << 3) | 4;
      header.write("NTSN", 12, "latin1");
      header.set(transmitTimestamp, 24);
      const kiss = Buffer.concat([header, encodeExtensionField(EF_UNIQUE_IDENTIFIER, uniqueId)]);
      expect(parseNtsReply(kiss, expected)).toEqual({kind: "kiss", code: "NTSN", authenticated: false});
      // Unprintable codes cannot reach a log
      header.set([0x1b, 0x5b, 0x41, 0x0a], 12);
      const control = Buffer.concat([header, encodeExtensionField(EF_UNIQUE_IDENTIFIER, uniqueId)]);
      expect(parseNtsReply(control, expected)).toEqual({kind: "kiss", code: "?[A?", authenticated: false});
      // Not a kiss code: stratum 1 without an authenticator is an unprotected reply
      header[1] = 1;
      const unprotected = Buffer.concat([header, encodeExtensionField(EF_UNIQUE_IDENTIFIER, uniqueId)]);
      expect(parseNtsReply(unprotected, expected)).toEqual({kind: "ignored", reason: "unprotected reply"});
    });

    it("refuses authentic replies with unusable cookies", () => {
      const oversized = encodeExtensionField(EF_NTS_COOKIE, Buffer.alloc(516));
      expect(parseNtsReply(reply({plaintext: oversized}), expected)).toEqual({
        kind: "invalid",
        reason: "cookie has an unacceptable length",
      });
      const many = Buffer.concat(Array(12).fill(encodeExtensionField(EF_NTS_COOKIE, Buffer.alloc(40, 1))));
      const parsed = parseNtsReply(reply({plaintext: many}), expected);
      expect(parsed.kind === "time" && parsed.cookies.length).toBe(8);
    });
  });

  describe("ntpTimestampToUnixMs", () => {
    const pivot = Date.UTC(2026, 0, 1);
    const seconds = (unixMs: number): number => (unixMs / 1000 + NTP_UNIX_EPOCH_OFFSET_S) % 2 ** 32;

    it("converts era 0 and era 1 timestamps", () => {
      expect(ntpTimestampToUnixMs(seconds(Date.UTC(2026, 10, 23)), 0, pivot)).toBe(Date.UTC(2026, 10, 23));
      expect(ntpTimestampToUnixMs(seconds(Date.UTC(2026, 10, 23)), 2 ** 31, pivot)).toBe(Date.UTC(2026, 10, 23) + 500);
      // RFC 5905 Figure 4: era 1 begins on 8 Feb 2036 with era offset 63,104 on that day
      expect(ntpTimestampToUnixMs(63_104, 0, pivot)).toBe(Date.UTC(2036, 1, 8));
      expect(ntpTimestampToUnixMs(0, 1, pivot)).toBeCloseTo(Date.UTC(2036, 1, 7, 6, 28, 16), 3);
      expect(ntpTimestampToUnixMs(2 ** 32 - 1, 0, pivot)).toBe(Date.UTC(2036, 1, 7, 6, 28, 15));
    });

    it("never returns a time before the pivot", () => {
      const justBefore = seconds(pivot - 1000);
      expect(ntpTimestampToUnixMs(justBefore, 0, pivot)).toBe(pivot - 1000 + 2 ** 32 * 1000);
      expect(ntpTimestampToUnixMs(seconds(pivot), 0, pivot)).toBe(pivot);
      for (const s of [0, 1, 63_104, 2 ** 31, seconds(pivot) - 1, seconds(pivot), 2 ** 32 - 1]) {
        const result = ntpTimestampToUnixMs(s, 0, pivot);
        expect(result).toBeGreaterThanOrEqual(pivot);
        expect(result).toBeLessThan(pivot + 2 ** 32 * 1000);
      }
    });

    it("follows a later pivot into later eras", () => {
      const later = Date.UTC(2200, 0, 1);
      const result = ntpTimestampToUnixMs(seconds(Date.UTC(2210, 5, 1)), 0, later);
      expect(result).toBe(Date.UTC(2210, 5, 1));
    });

    it("rejects values that are not 32-bit fields", () => {
      for (const bad of [-1, 2 ** 32, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => ntpTimestampToUnixMs(bad, 0, pivot)).toThrow("Invalid NTP timestamp");
        expect(() => ntpTimestampToUnixMs(0, bad, pivot)).toThrow("Invalid NTP timestamp");
      }
      expect(() => ntpTimestampToUnixMs(0, 0, Number.NaN)).toThrow("Invalid NTP timestamp");
      expect(() => ntpTimestampToUnixMs(0, 0, -1)).toThrow("Invalid NTP timestamp");
    });
  });
});
