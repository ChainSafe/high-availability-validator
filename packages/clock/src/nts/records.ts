import {AEAD_AES_SIV_CMAC_256} from "./aead.js";

// NTS-KE messages (RFC 8915 section 4): a sequence of records, the last one "End of Message".
// The response is read from a TLS stream whose server is authenticated, but it is still parsed
// as hostile input: every length is checked and every loop is bounded.

/** RFC 8915 section 4 and 7.1 */
export const NTS_KE_PORT = 4460;
/** RFC 8915 section 4 and 7.2 */
export const NTS_KE_ALPN = "ntske/1";
/** RFC 8915 4.3 and 7.3 */
export const NTS_EXPORTER_LABEL = "EXPORTER-network-time-security";
/** Protocol ID of NTPv4 (RFC 8915 5.1: "the first two octets SHALL be zero") */
export const NTS_NEXT_PROTOCOL_NTPV4 = 0;
/** RFC 8915 4.1.8: the port when the server sends no port record */
export const NTP_PORT = 123;

/** Record Type numbers, RFC 8915 4.1.1 to 4.1.8 */
export const KE_END_OF_MESSAGE = 0;
export const KE_NEXT_PROTOCOL = 1;
export const KE_ERROR = 2;
export const KE_WARNING = 3;
export const KE_AEAD_ALGORITHM = 4;
export const KE_NEW_COOKIE = 5;
export const KE_NTPV4_SERVER = 6;
export const KE_NTPV4_PORT = 7;

/** "clients SHOULD accept responses of at least 65536 octets" (RFC 8915 section 4) */
export const MAX_KE_RESPONSE_BYTES = 65536;
const MAX_KE_RECORDS = 64;
const RECORD_HEADER_BYTES = 4;
/** "Servers ... SHOULD send eight" (RFC 8915 4.1.6); the client keeps eight (5.7) */
export const MAX_COOKIES = 8;
/** Our limit: a cookie and its placeholders must fit one unfragmented datagram (RFC 8915 5.7) */
export const MAX_COOKIE_BYTES = 512;
/** A DNS name is at most 253 characters */
const SERVER_NAME = /^[A-Za-z0-9._:-]{1,253}$/;

export interface KeRecord {
  critical: boolean;
  type: number;
  body: Buffer;
}

export class NtsKeError extends Error {
  constructor(
    message: string,
    /** Error code of the server's Error record (RFC 8915 4.1.3), when that is the reason */
    readonly serverErrorCode: number | null = null
  ) {
    super(message);
    this.name = "NtsKeError";
  }
}

export function encodeKeRecord(record: {critical: boolean; type: number; body: Uint8Array}): Buffer {
  if (!Number.isInteger(record.type) || record.type < 0 || record.type > 0x7fff) {
    throw new Error("Invalid NTS-KE record type");
  }
  if (record.body.length > 0xffff) throw new Error("NTS-KE record body is too long");
  const out = Buffer.alloc(RECORD_HEADER_BYTES + record.body.length);
  out.writeUInt16BE((record.critical ? 0x8000 : 0) | record.type, 0);
  out.writeUInt16BE(record.body.length, 2);
  out.set(record.body, RECORD_HEADER_BYTES);
  return out;
}

function uint16(value: number): Buffer {
  const out = Buffer.alloc(2);
  out.writeUInt16BE(value, 0);
  return out;
}

/**
 * The one request this client sends: NTPv4 with AEAD_AES_SIV_CMAC_256. It names no server or
 * port of its own (RFC 8915 4.1.7, 4.1.8: optional for the client).
 */
export function encodeKeRequest(): Buffer {
  return Buffer.concat([
    encodeKeRecord({critical: true, type: KE_NEXT_PROTOCOL, body: uint16(NTS_NEXT_PROTOCOL_NTPV4)}),
    encodeKeRecord({critical: false, type: KE_AEAD_ALGORITHM, body: uint16(AEAD_AES_SIV_CMAC_256)}),
    encodeKeRecord({critical: true, type: KE_END_OF_MESSAGE, body: new Uint8Array(0)}),
  ]);
}

/**
 * Splits what has arrived so far into records. Returns null until the End of Message record is
 * complete. Throws once the bytes cannot be a message this client accepts.
 */
export function decodeKeRecords(received: Buffer): {records: KeRecord[]; bytesUsed: number} | null {
  if (received.length > MAX_KE_RESPONSE_BYTES) {
    throw new NtsKeError(`NTS-KE response exceeds ${MAX_KE_RESPONSE_BYTES} bytes`);
  }
  const records: KeRecord[] = [];
  let offset = 0;
  while (received.length - offset >= RECORD_HEADER_BYTES) {
    const head = received.readUInt16BE(offset);
    const length = received.readUInt16BE(offset + 2);
    if (received.length - offset - RECORD_HEADER_BYTES < length) return null;
    const type = head & 0x7fff;
    const bodyStart = offset + RECORD_HEADER_BYTES;
    records.push({critical: (head & 0x8000) !== 0, type, body: received.subarray(bodyStart, bodyStart + length)});
    offset = bodyStart + length;
    if (type === KE_END_OF_MESSAGE) return {records, bytesUsed: offset};
    if (records.length >= MAX_KE_RECORDS) throw new NtsKeError("NTS-KE response has too many records");
  }
  return null;
}

export interface KeResponse {
  /** Opaque: "clients MUST NOT attempt to interpret them" (RFC 8915 4.1.6) */
  cookies: Buffer[];
  /** NTPv4 Server Negotiation, without a trailing dot. Null: the NTS-KE server's own address. */
  ntpHost: string | null;
  /** NTPv4 Port Negotiation. Null: 123. */
  ntpPort: number | null;
}

/** Applies RFC 8915 4.1 to a complete response to `encodeKeRequest()` */
export function parseKeResponse(records: readonly KeRecord[]): KeResponse {
  const end = records.at(-1);
  if (end === undefined || end.type !== KE_END_OF_MESSAGE)
    throw new NtsKeError("NTS-KE response has no End of Message");
  if (!end.critical || end.body.length !== 0) throw new NtsKeError("Malformed End of Message record");

  // First: an Error record voids everything else in the message (4.1.3)
  for (const record of records) {
    if (record.type === KE_ERROR) {
      if (record.body.length !== 2) throw new NtsKeError("Malformed Error record");
      const code = record.body.readUInt16BE(0);
      throw new NtsKeError(`NTS-KE server answered with error code ${code}`, code);
    }
    // No warning code is defined, and "unrecognized warning codes MUST be treated as errors" (4.1.4)
    if (record.type === KE_WARNING) throw new NtsKeError("NTS-KE server answered with a warning");
  }

  let nextProtocols: Buffer | null = null;
  let aead: Buffer | null = null;
  let ntpHost: string | null = null;
  let ntpPort: number | null = null;
  const cookies: Buffer[] = [];
  for (const record of records.slice(0, -1)) {
    switch (record.type) {
      case KE_NEXT_PROTOCOL:
        if (nextProtocols !== null) throw new NtsKeError("More than one Next Protocol Negotiation record");
        if (!record.critical) throw new NtsKeError("Next Protocol Negotiation record is not critical");
        nextProtocols = record.body;
        break;
      case KE_AEAD_ALGORITHM:
        if (aead !== null) throw new NtsKeError("More than one AEAD Algorithm Negotiation record");
        aead = record.body;
        break;
      case KE_NEW_COOKIE:
        if (record.body.length === 0 || record.body.length > MAX_COOKIE_BYTES) {
          throw new NtsKeError("NTS cookie has an unacceptable length");
        }
        // Copy: the record points into the receive buffer
        if (cookies.length < MAX_COOKIES) cookies.push(Buffer.from(record.body));
        break;
      case KE_NTPV4_SERVER:
        if (ntpHost !== null) throw new NtsKeError("More than one NTPv4 Server Negotiation record");
        ntpHost = parseServerName(record.body);
        break;
      case KE_NTPV4_PORT:
        if (ntpPort !== null) throw new NtsKeError("More than one NTPv4 Port Negotiation record");
        if (record.body.length !== 2 || record.body.readUInt16BE(0) === 0) {
          throw new NtsKeError("Malformed NTPv4 Port Negotiation record");
        }
        ntpPort = record.body.readUInt16BE(0);
        break;
      case KE_END_OF_MESSAGE:
        // `decodeKeRecords` stops at the first one; a hand-built list may not
        throw new NtsKeError("End of Message is not the last record");
      default:
        if (record.critical) throw new NtsKeError(`Unrecognized critical record type ${record.type}`);
    }
  }

  // The response lists a subset of the request (4.1.2), which offered NTPv4 alone
  if (nextProtocols === null) throw new NtsKeError("NTS-KE response has no Next Protocol Negotiation record");
  if (nextProtocols.length !== 2 || nextProtocols.readUInt16BE(0) !== NTS_NEXT_PROTOCOL_NTPV4) {
    throw new NtsKeError("NTS-KE server did not select NTPv4 alone");
  }
  // "In responses, it MUST include at most one"; empty means none of ours is supported (4.1.5)
  if (aead === null) throw new NtsKeError("NTS-KE response has no AEAD Algorithm Negotiation record");
  if (aead.length !== 2 || aead.readUInt16BE(0) !== AEAD_AES_SIV_CMAC_256) {
    throw new NtsKeError("NTS-KE server did not select AEAD_AES_SIV_CMAC_256");
  }
  if (cookies.length === 0) throw new NtsKeError("NTS-KE response has no cookie");
  return {cookies, ntpHost, ntpPort};
}

/** An IPv4 address, an IPv6 address or a domain name in ASCII (RFC 8915 4.1.7) */
function parseServerName(body: Buffer): string {
  for (const byte of body) {
    if (byte < 0x21 || byte > 0x7e) throw new NtsKeError("Malformed NTPv4 Server Negotiation record");
  }
  let name = body.toString("latin1");
  // "the recipient MUST treat it as a FQDN": the name is already absolute for us
  if (name.endsWith(".")) name = name.slice(0, -1);
  if (!SERVER_NAME.test(name)) throw new NtsKeError("Malformed NTPv4 Server Negotiation record");
  return name.toLowerCase();
}
