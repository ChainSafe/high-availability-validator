import crypto from "node:crypto";
import {SIV_TAG_BYTES, sivDecrypt, sivEncrypt} from "./aead.js";
import {MAX_COOKIES, MAX_COOKIE_BYTES} from "./records.js";

// NTS-protected NTPv4 packets (RFC 8915 section 5 on the header of RFC 5905 7.3). A reply
// comes from an untrusted network: nothing in it is read as time before its unique identifier
// and its AEAD tag have been checked.

/** RFC 5905 Figure 8: 12 words */
export const NTP_HEADER_BYTES = 48;
/** Extension Field Types, RFC 8915 5.3 to 5.6 */
export const EF_UNIQUE_IDENTIFIER = 0x0104;
export const EF_NTS_COOKIE = 0x0204;
export const EF_NTS_COOKIE_PLACEHOLDER = 0x0304;
export const EF_NTS_AUTHENTICATOR = 0x0404;
/** "The string MUST be at least 32 octets long" (RFC 8915 5.3) */
export const UNIQUE_IDENTIFIER_BYTES = 32;
/** N_REQ of RFC 8915 5.6 for an AEAD with unlimited nonce length: 16, so no Additional Padding */
export const NONCE_BYTES = 16;
/** Seconds from the NTP prime epoch to 1 Jan 1970 (RFC 5905 Figure 4) */
export const NTP_UNIX_EPOCH_OFFSET_S = 2_208_988_800;
const ERA_SECONDS = 2 ** 32;

/** RFC 5905 7.3: LI 0, VN 4, Mode 3 (client) */
const CLIENT_FIRST_BYTE = (4 << 3) | 3;
const MODE_SERVER = 4;
const VERSION = 4;
const EF_HEADER_BYTES = 4;
/**
 * RFC 7822 7.5.1.4: without a MAC every extension field is at least 16 octets and the last one
 * at least 28. The last field of a request is its authenticator, which is 40.
 */
const MIN_EF_BYTES = 16;
/** A request stays below 1280 octets (RFC 8915 5.7); a reply is meant to be no larger than its request (5.5) */
export const MAX_REQUEST_BYTES = 1232;
const MAX_REPLY_BYTES = 2048;
const MAX_EXTENSION_FIELDS = 32;

export interface NtsRequestInput {
  c2sKey: Uint8Array;
  /** Sent once, never again */
  cookie: Uint8Array;
  /** Extra cookies wanted in the reply, at most 7 (RFC 8915 5.7) */
  placeholders: number;
  /** `UNIQUE_IDENTIFIER_BYTES` from a CSPRNG */
  uniqueId: Uint8Array;
  /** 8 random bytes: the server echoes them as the origin timestamp. No local time leaves the client. */
  transmitTimestamp: Uint8Array;
  /** `NONCE_BYTES` from a CSPRNG */
  nonce: Uint8Array;
}

function pad4(length: number): number {
  return (length + 3) & ~3;
}

export function encodeExtensionField(type: number, body: Uint8Array): Buffer {
  const length = Math.max(MIN_EF_BYTES, EF_HEADER_BYTES + pad4(body.length));
  if (length > 0xffff) throw new Error("NTP extension field is too long");
  const out = Buffer.alloc(length);
  out.writeUInt16BE(type, 0);
  // "the length of the entire extension field in octets, including the Padding field" (RFC 5905 7.5)
  out.writeUInt16BE(length, 2);
  out.set(body, EF_HEADER_BYTES);
  return out;
}

/** How many placeholders fit beside this cookie without passing `MAX_REQUEST_BYTES` */
export function maxPlaceholders(cookieBytes: number): number {
  const field = Math.max(MIN_EF_BYTES, EF_HEADER_BYTES + pad4(cookieBytes));
  const fixed =
    NTP_HEADER_BYTES +
    EF_HEADER_BYTES +
    UNIQUE_IDENTIFIER_BYTES +
    field +
    // Authenticator: header, two lengths, nonce, tag of an empty plaintext
    EF_HEADER_BYTES +
    4 +
    NONCE_BYTES +
    SIV_TAG_BYTES;
  return Math.max(0, Math.min(MAX_COOKIES - 1, Math.floor((MAX_REQUEST_BYTES - fixed) / field)));
}

/**
 * A client request (RFC 8915 5.7): header, Unique Identifier, NTS Cookie, placeholders, then the
 * authenticator over all of it. Nothing is encrypted: the plaintext is empty.
 */
export function buildNtsRequest(input: NtsRequestInput): Buffer {
  if (input.uniqueId.length !== UNIQUE_IDENTIFIER_BYTES) throw new Error("Invalid unique identifier length");
  if (input.transmitTimestamp.length !== 8) throw new Error("Invalid transmit timestamp length");
  if (input.nonce.length !== NONCE_BYTES) throw new Error("Invalid nonce length");
  if (input.cookie.length === 0 || input.cookie.length > MAX_COOKIE_BYTES) throw new Error("Invalid cookie length");
  if (
    !Number.isInteger(input.placeholders) ||
    input.placeholders < 0 ||
    input.placeholders > maxPlaceholders(input.cookie.length)
  ) {
    throw new Error("Invalid number of cookie placeholders");
  }
  const header = Buffer.alloc(NTP_HEADER_BYTES);
  header[0] = CLIENT_FIRST_BYTE;
  header.set(input.transmitTimestamp, 40);
  const parts = [
    header,
    encodeExtensionField(EF_UNIQUE_IDENTIFIER, input.uniqueId),
    encodeExtensionField(EF_NTS_COOKIE, input.cookie),
  ];
  // "The body length ... MUST be the same as the body length of the NTS Cookie extension field" (5.5)
  const placeholder = encodeExtensionField(EF_NTS_COOKIE_PLACEHOLDER, new Uint8Array(pad4(input.cookie.length)));
  for (let i = 0; i < input.placeholders; i++) parts.push(placeholder);
  const associatedData = Buffer.concat(parts);
  const ciphertext = sivEncrypt(input.c2sKey, associatedData, input.nonce, new Uint8Array(0));
  const body = Buffer.alloc(4 + NONCE_BYTES + pad4(ciphertext.length));
  body.writeUInt16BE(NONCE_BYTES, 0);
  body.writeUInt16BE(ciphertext.length, 2);
  body.set(input.nonce, 4);
  body.set(ciphertext, 4 + NONCE_BYTES);
  return Buffer.concat([associatedData, encodeExtensionField(EF_NTS_AUTHENTICATOR, body)]);
}

/** The header fields a time sample is derived from. Authenticated. */
export interface NtpServerHeader {
  /** Leap Indicator: 3 = "unknown (clock unsynchronized)" (RFC 5905 Figure 9) */
  leap: number;
  /** 1 = primary, 2-15 = secondary; 0 and 16 and above never give time (RFC 5905 Figure 11) */
  stratum: number;
  /** log2 seconds */
  precisionExponent: number;
  rootDelayMs: number;
  rootDispersionMs: number;
  /** Era offset, seconds */
  transmitSeconds: number;
  /** In 2^-32 seconds */
  transmitFraction: number;
}

export type NtsReply =
  /** Not a reply to this request, or not authentic. The exchange keeps waiting. */
  | {kind: "ignored"; reason: string}
  /**
   * Kiss-o'-Death (RFC 5905 7.4). Unauthenticated ones carry only the right unique identifier,
   * which anyone on the path can copy from the request.
   */
  | {kind: "kiss"; code: string; authenticated: boolean}
  /** Authentic, and unusable: the exchange fails */
  | {kind: "invalid"; reason: string}
  | {kind: "time"; header: NtpServerHeader; cookies: Buffer[]};

interface ExtensionField {
  type: number;
  offset: number;
  body: Buffer;
}

/** Fields of `data` from `start`. Null when the bytes are not a sequence of extension fields. */
function readExtensionFields(data: Buffer, start: number, minBytes: number): ExtensionField[] | null {
  const fields: ExtensionField[] = [];
  let offset = start;
  while (offset < data.length) {
    if (fields.length >= MAX_EXTENSION_FIELDS || data.length - offset < EF_HEADER_BYTES) return null;
    const length = data.readUInt16BE(offset + 2);
    if (length < minBytes || length % 4 !== 0 || length > data.length - offset) return null;
    fields.push({
      type: data.readUInt16BE(offset),
      offset,
      body: data.subarray(offset + EF_HEADER_BYTES, offset + length),
    });
    offset += length;
  }
  return fields;
}

/**
 * Checks a datagram against one outstanding request, in the order RFC 8915 5.7 gives: the
 * unique identifier, then authenticity under the S2C key, and only then the header.
 */
export function parseNtsReply(
  datagram: Uint8Array,
  request: {s2cKey: Uint8Array; uniqueId: Uint8Array; transmitTimestamp: Uint8Array}
): NtsReply {
  if (datagram.length < NTP_HEADER_BYTES || datagram.length > MAX_REPLY_BYTES || datagram.length % 4 !== 0) {
    return {kind: "ignored", reason: "not an NTP packet"};
  }
  const packet = Buffer.from(datagram.buffer, datagram.byteOffset, datagram.length);
  const fields = readExtensionFields(packet, NTP_HEADER_BYTES, MIN_EF_BYTES);
  if (fields === null) return {kind: "ignored", reason: "malformed extension fields"};

  // Fields after the authenticator are not authenticated: "The client MUST discard" them
  const authenticatorIndex = fields.findIndex((field) => field.type === EF_NTS_AUTHENTICATOR);
  const covered = authenticatorIndex === -1 ? fields : fields.slice(0, authenticatorIndex);
  const identifiers = covered.filter((field) => field.type === EF_UNIQUE_IDENTIFIER);
  if (identifiers.length !== 1) return {kind: "ignored", reason: "no unique identifier"};
  const identifier = identifiers[0].body;
  if (
    identifier.length !== request.uniqueId.length ||
    !crypto.timingSafeEqual(identifier, Buffer.from(request.uniqueId))
  ) {
    return {kind: "ignored", reason: "unique identifier of another request"};
  }

  const mode = packet[0] & 0x07;
  const stratum = packet[1];
  if (authenticatorIndex === -1) {
    // "the client MUST discard unprotected responses to NTS-protected requests". A KoD cannot be
    // protected when the server could not use the cookie (NTS NAK); the caller decides what an
    // unauthenticated one is worth.
    if (mode === MODE_SERVER && stratum === 0 && originMatches(packet, request.transmitTimestamp)) {
      return {kind: "kiss", code: kissCode(packet), authenticated: false};
    }
    return {kind: "ignored", reason: "unprotected reply"};
  }

  const authenticator = fields[authenticatorIndex];
  if (authenticator.body.length < 4) return {kind: "ignored", reason: "malformed authenticator"};
  const nonceLength = authenticator.body.readUInt16BE(0);
  const ciphertextLength = authenticator.body.readUInt16BE(2);
  const ciphertextStart = 4 + pad4(nonceLength);
  if (
    nonceLength < 1 ||
    ciphertextLength < SIV_TAG_BYTES ||
    ciphertextStart + pad4(ciphertextLength) > authenticator.body.length
  ) {
    return {kind: "ignored", reason: "malformed authenticator"};
  }
  let plaintext: Buffer;
  try {
    plaintext = sivDecrypt(
      request.s2cKey,
      // "from the start of the NTP header ... to the end of the last extension field that precedes" (5.6)
      packet.subarray(0, authenticator.offset),
      authenticator.body.subarray(4, 4 + nonceLength),
      authenticator.body.subarray(ciphertextStart, ciphertextStart + ciphertextLength)
    );
  } catch {
    return {kind: "ignored", reason: "authentication failed"};
  }

  // Authentic from here on
  if (mode !== MODE_SERVER) return {kind: "invalid", reason: "reply is not in server mode"};
  if (((packet[0] >> 3) & 0x07) !== VERSION) return {kind: "invalid", reason: "reply is not NTP version 4"};
  if (!originMatches(packet, request.transmitTimestamp)) {
    return {kind: "invalid", reason: "origin timestamp does not match the request"};
  }
  if (stratum === 0) return {kind: "kiss", code: kissCode(packet), authenticated: true};

  // Encrypted fields "MAY be arbitrarily short (but still MUST be a multiple of 4 octets)" (5.6)
  const encrypted = readExtensionFields(plaintext, 0, EF_HEADER_BYTES);
  if (encrypted === null) return {kind: "invalid", reason: "malformed encrypted extension fields"};
  const cookies: Buffer[] = [];
  for (const field of encrypted) {
    if (field.type !== EF_NTS_COOKIE) continue;
    if (field.body.length === 0 || field.body.length > MAX_COOKIE_BYTES) {
      return {kind: "invalid", reason: "cookie has an unacceptable length"};
    }
    if (cookies.length < MAX_COOKIES) cookies.push(Buffer.from(field.body));
  }
  return {
    kind: "time",
    header: {
      leap: packet[0] >> 6,
      stratum,
      precisionExponent: packet.readInt8(3),
      rootDelayMs: shortFormatMs(packet.readUInt32BE(4)),
      rootDispersionMs: shortFormatMs(packet.readUInt32BE(8)),
      transmitSeconds: packet.readUInt32BE(40),
      transmitFraction: packet.readUInt32BE(44),
    },
    cookies,
  };
}

/** RFC 5905 7.3: the origin timestamp of a reply is the transmit timestamp of its request */
function originMatches(packet: Buffer, transmitTimestamp: Uint8Array): boolean {
  return packet.subarray(24, 32).equals(Buffer.from(transmitTimestamp));
}

/** NTP short format: 16 bits of seconds, 16 bits of fraction (RFC 5905 section 6) */
function shortFormatMs(value: number): number {
  return (value / 65536) * 1000;
}

/** Four ASCII characters in the Reference ID (RFC 5905 7.4), made safe to log */
function kissCode(packet: Buffer): string {
  let code = "";
  for (const byte of packet.subarray(12, 16)) {
    if (byte === 0) break;
    code += byte >= 0x21 && byte <= 0x7e ? String.fromCharCode(byte) : "?";
  }
  return code;
}

/**
 * Unix milliseconds of an NTP timestamp. Its 32 bits of seconds wrap every 136 years (era 0
 * ends in 2036), so the era is the one that puts the result in the 2^32 seconds from `pivot`.
 * The pivot is a date this software cannot run before; it is not a reading of the current time.
 */
export function ntpTimestampToUnixMs(seconds: number, fraction: number, pivotUnixMs: number): number {
  if (
    !Number.isInteger(seconds) ||
    seconds < 0 ||
    seconds >= ERA_SECONDS ||
    !Number.isInteger(fraction) ||
    fraction < 0 ||
    fraction >= ERA_SECONDS ||
    !Number.isFinite(pivotUnixMs) ||
    pivotUnixMs < 0
  ) {
    throw new Error("Invalid NTP timestamp or era pivot");
  }
  const pivotNtpSeconds = Math.floor(pivotUnixMs / 1000) + NTP_UNIX_EPOCH_OFFSET_S;
  // RFC 5905 section 6: s = era * 2^32 + timestamp
  let ntpSeconds = Math.floor(pivotNtpSeconds / ERA_SECONDS) * ERA_SECONDS + seconds;
  if (ntpSeconds < pivotNtpSeconds) ntpSeconds += ERA_SECONDS;
  return (ntpSeconds - NTP_UNIX_EPOCH_OFFSET_S) * 1000 + (fraction / ERA_SECONDS) * 1000;
}
