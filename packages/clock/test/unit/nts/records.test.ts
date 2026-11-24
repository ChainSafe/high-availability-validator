import {describe, expect, it} from "vitest";
import {
  KE_AEAD_ALGORITHM,
  KE_END_OF_MESSAGE,
  KE_ERROR,
  KE_NEW_COOKIE,
  KE_NEXT_PROTOCOL,
  KE_NTPV4_PORT,
  KE_NTPV4_SERVER,
  KE_WARNING,
  KeRecord,
  MAX_KE_RESPONSE_BYTES,
  NTS_EXPORTER_LABEL,
  NTS_KE_ALPN,
  NTS_KE_PORT,
  decodeKeRecords,
  encodeKeRecord,
  encodeKeRequest,
  parseKeResponse,
} from "../../../src/nts/records.js";

const u16 = (value: number): Buffer => Buffer.from([value >> 8, value & 0xff]);
const record = (type: number, body: Buffer = Buffer.alloc(0), critical = false): KeRecord => ({critical, type, body});
const END = record(KE_END_OF_MESSAGE, Buffer.alloc(0), true);
const NEXT = record(KE_NEXT_PROTOCOL, u16(0), true);
const AEAD = record(KE_AEAD_ALGORITHM, u16(15));
const COOKIE = record(KE_NEW_COOKIE, Buffer.alloc(100, 1));
const encode = (records: KeRecord[]): Buffer => Buffer.concat(records.map(encodeKeRecord));

describe("NTS-KE records", () => {
  it("uses the registered constants of RFC 8915", () => {
    expect(NTS_KE_PORT).toBe(4460);
    expect(NTS_KE_ALPN).toBe("ntske/1");
    // Section 7.2: 0x6E 0x74 0x73 0x6B 0x65 0x2F 0x31
    expect(Buffer.from(NTS_KE_ALPN, "latin1").toString("hex")).toBe("6e74736b652f31");
    expect(NTS_EXPORTER_LABEL).toBe("EXPORTER-network-time-security");
    expect([
      KE_END_OF_MESSAGE,
      KE_NEXT_PROTOCOL,
      KE_ERROR,
      KE_WARNING,
      KE_AEAD_ALGORITHM,
      KE_NEW_COOKIE,
      KE_NTPV4_SERVER,
      KE_NTPV4_PORT,
    ]).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("encodes the request byte for byte", () => {
    // Next Protocol (critical) = NTPv4, AEAD = 15, End of Message (critical)
    expect(encodeKeRequest().toString("hex")).toBe("80010002" + "0000" + "00040002" + "000f" + "80000000");
  });

  it("puts the critical bit in the most significant bit of the first octet", () => {
    const bytes = encodeKeRecord(record(0x1234, Buffer.from("ab"), true));
    expect(bytes[0] >> 7).toBe(1);
    expect(((bytes[0] & 0x7f) << 8) + bytes[1]).toBe(0x1234);
    expect(bytes.readUInt16BE(2)).toBe(2);
    expect(() => encodeKeRecord(record(0x8000))).toThrow("record type");
    expect(() => encodeKeRecord(record(1, Buffer.alloc(65536)))).toThrow("too long");
  });

  it("waits for End of Message, whatever the chunking", () => {
    const message = encode([NEXT, AEAD, COOKIE, END]);
    for (let length = 0; length < message.length; length++) {
      expect(decodeKeRecords(message.subarray(0, length))).toBeNull();
    }
    const decoded = decodeKeRecords(message);
    expect(decoded?.bytesUsed).toBe(message.length);
    expect(decoded?.records.map((r) => [r.critical, r.type, r.body.length])).toEqual([
      [true, 1, 2],
      [false, 4, 2],
      [false, 5, 100],
      [true, 0, 0],
    ]);
    // Stops at the first End of Message
    expect(decodeKeRecords(Buffer.concat([message, Buffer.from("extra")]))?.bytesUsed).toBe(message.length);
  });

  it("bounds what it reads", () => {
    expect(() => decodeKeRecords(Buffer.alloc(MAX_KE_RESPONSE_BYTES + 1))).toThrow("exceeds 65536 bytes");
    expect(() => decodeKeRecords(encode(Array(64).fill(record(100))))).toThrow("too many records");
    // A record that claims more than will ever fit in the limit never completes
    const greedy = Buffer.concat([Buffer.from([0x00, 0x64, 0xff, 0xff]), Buffer.alloc(1000)]);
    expect(decodeKeRecords(greedy)).toBeNull();
  });

  it("accepts a correct response", () => {
    const response = parseKeResponse([
      NEXT,
      AEAD,
      record(KE_NTPV4_SERVER, Buffer.from("NTP.Example.Test.")),
      record(KE_NTPV4_PORT, u16(4123)),
      record(77, Buffer.from("ignored")),
      COOKIE,
      record(KE_NEW_COOKIE, Buffer.alloc(100, 2)),
      END,
    ]);
    expect(response.ntpHost).toBe("ntp.example.test");
    expect(response.ntpPort).toBe(4123);
    expect(response.cookies.map((cookie) => cookie[0])).toEqual([1, 2]);
    expect(parseKeResponse([NEXT, AEAD, COOKIE, END])).toMatchObject({ntpHost: null, ntpPort: null});
    expect(
      parseKeResponse([AEAD, COOKIE, record(KE_NTPV4_SERVER, Buffer.from("2001:db8::1")), NEXT, END]).ntpHost
    ).toBe("2001:db8::1");
  });

  it("keeps at most eight cookies and copies them", () => {
    const body = Buffer.alloc(100, 5);
    const response = parseKeResponse([NEXT, AEAD, ...Array(12).fill(record(KE_NEW_COOKIE, body)), END]);
    expect(response.cookies).toHaveLength(8);
    body.fill(0);
    expect(response.cookies[0][0]).toBe(5);
  });

  it.each<[string, KeRecord[], string]>([
    ["no records", [], "no End of Message"],
    ["no End of Message", [NEXT, AEAD, COOKIE], "no End of Message"],
    ["a non-critical End of Message", [NEXT, AEAD, COOKIE, record(0)], "Malformed End of Message"],
    ["an End of Message with a body", [NEXT, AEAD, COOKIE, record(0, u16(1), true)], "Malformed End of Message"],
    ["two End of Message records", [NEXT, AEAD, COOKIE, END, END], "not the last record"],
    ["an Error record", [NEXT, AEAD, COOKIE, record(KE_ERROR, u16(1), true), END], "error code 1"],
    ["an Error record alone", [record(KE_ERROR, u16(2), true), END], "error code 2"],
    ["a malformed Error record", [record(KE_ERROR, Buffer.alloc(3), true), END], "Malformed Error record"],
    ["a Warning record", [NEXT, AEAD, COOKIE, record(KE_WARNING, u16(0), true), END], "warning"],
    [
      "an unknown critical record",
      [NEXT, AEAD, COOKIE, record(99, Buffer.alloc(0), true), END],
      "Unrecognized critical record type 99",
    ],
    ["no Next Protocol record", [AEAD, COOKIE, END], "no Next Protocol"],
    ["two Next Protocol records", [NEXT, NEXT, AEAD, COOKIE, END], "More than one Next Protocol"],
    ["a non-critical Next Protocol record", [record(KE_NEXT_PROTOCOL, u16(0)), AEAD, COOKIE, END], "not critical"],
    [
      "an empty Next Protocol record",
      [record(KE_NEXT_PROTOCOL, Buffer.alloc(0), true), AEAD, COOKIE, END],
      "did not select NTPv4",
    ],
    ["another protocol", [record(KE_NEXT_PROTOCOL, u16(1), true), AEAD, COOKIE, END], "did not select NTPv4"],
    [
      "a protocol that was not offered",
      [record(KE_NEXT_PROTOCOL, Buffer.concat([u16(0), u16(1)]), true), AEAD, COOKIE, END],
      "did not select NTPv4",
    ],
    [
      "an odd Next Protocol body",
      [record(KE_NEXT_PROTOCOL, Buffer.alloc(3), true), AEAD, COOKIE, END],
      "did not select NTPv4",
    ],
    ["no AEAD record", [NEXT, COOKIE, END], "no AEAD Algorithm"],
    ["two AEAD records", [NEXT, AEAD, AEAD, COOKIE, END], "More than one AEAD"],
    ["an empty AEAD record", [NEXT, record(KE_AEAD_ALGORITHM), COOKIE, END], "did not select AEAD_AES_SIV_CMAC_256"],
    ["another AEAD", [NEXT, record(KE_AEAD_ALGORITHM, u16(16)), COOKIE, END], "did not select AEAD_AES_SIV_CMAC_256"],
    [
      "two AEADs",
      [NEXT, record(KE_AEAD_ALGORITHM, Buffer.concat([u16(15), u16(16)])), COOKIE, END],
      "did not select AEAD_AES_SIV_CMAC_256",
    ],
    ["no cookie", [NEXT, AEAD, END], "no cookie"],
    ["an empty cookie", [NEXT, AEAD, record(KE_NEW_COOKIE), END], "unacceptable length"],
    ["an oversized cookie", [NEXT, AEAD, record(KE_NEW_COOKIE, Buffer.alloc(513)), END], "unacceptable length"],
    [
      "two server records",
      [NEXT, AEAD, COOKIE, record(KE_NTPV4_SERVER, Buffer.from("a")), record(KE_NTPV4_SERVER, Buffer.from("b")), END],
      "More than one NTPv4 Server",
    ],
    [
      "a server name with a space",
      [NEXT, AEAD, COOKIE, record(KE_NTPV4_SERVER, Buffer.from("a b")), END],
      "Malformed NTPv4 Server",
    ],
    [
      "a server name with a newline",
      [NEXT, AEAD, COOKIE, record(KE_NTPV4_SERVER, Buffer.from("a\nCONNECT x 1")), END],
      "Malformed NTPv4 Server",
    ],
    [
      "a server name with a slash",
      [NEXT, AEAD, COOKIE, record(KE_NTPV4_SERVER, Buffer.from("a/b")), END],
      "Malformed NTPv4 Server",
    ],
    [
      "a non-ASCII server name",
      [NEXT, AEAD, COOKIE, record(KE_NTPV4_SERVER, Buffer.from([0xc3, 0xa9])), END],
      "Malformed NTPv4 Server",
    ],
    ["an empty server name", [NEXT, AEAD, COOKIE, record(KE_NTPV4_SERVER), END], "Malformed NTPv4 Server"],
    [
      "a server name of 254 characters",
      [NEXT, AEAD, COOKIE, record(KE_NTPV4_SERVER, Buffer.alloc(254, 0x61)), END],
      "Malformed NTPv4 Server",
    ],
    [
      "two port records",
      [NEXT, AEAD, COOKIE, record(KE_NTPV4_PORT, u16(1)), record(KE_NTPV4_PORT, u16(2)), END],
      "More than one NTPv4 Port",
    ],
    ["port 0", [NEXT, AEAD, COOKIE, record(KE_NTPV4_PORT, u16(0)), END], "Malformed NTPv4 Port"],
    [
      "a port of three octets",
      [NEXT, AEAD, COOKIE, record(KE_NTPV4_PORT, Buffer.alloc(3, 1)), END],
      "Malformed NTPv4 Port",
    ],
  ])("refuses a response with %s", (_what, records, message) => {
    expect(() => parseKeResponse(records)).toThrow(message);
  });
});
