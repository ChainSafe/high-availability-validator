import {KeyObject, constants, createDecipheriv, privateDecrypt} from "node:crypto";

// Opens the answer AWS KMS gives an attested caller (04 "aws-kms-nitro").
//
// When a KMS request carries an attestation document, KMS does not return the plaintext. It
// returns `CiphertextForRecipient`: the plaintext encrypted so that only the holder of the
// private key named in the attestation document can read it. AWS does not document the format
// of that field. What is known comes from AWS's own enclave client, which parses it
// (aws-nitro-enclaves-sdk-c, `source/cms.c`), and from the two responses kept in that
// repository's tests. It is a CMS EnvelopedData message (RFC 5652, section 6):
//
//   - a random AES-256 key encrypts the plaintext in CBC mode;
//   - that AES key is encrypted to the caller's RSA public key with RSA-OAEP, using SHA-256
//     both as the hash and inside the mask generation function;
//   - both ciphertexts travel in one ASN.1 structure.
//
// This file reads exactly that structure and nothing else. It is not a CMS library: any
// message with another algorithm, another recipient type, a second recipient, an optional
// field AWS does not send, or bytes after the end is refused. The full layout, with sources,
// is in specs/remote-signer/04-secrets.md.

/** KMS never returns more than this in `CiphertextForRecipient` (KMS API reference, Decrypt) */
export const MAX_ENVELOPE_BYTES = 6144;
/** An AES block, and the size of the CBC initialisation vector (RFC 3565, section 4.1) */
const AES_BLOCK_BYTES = 16;
const AES_256_KEY_BYTES = 32;
/** KMS returns at most 4096 bytes of plaintext; CBC padding adds at most one block */
const MAX_CONTENT_BYTES = 4096 + AES_BLOCK_BYTES;
/** RSA-2048 to RSA-4096: the encrypted AES key is as long as the RSA modulus */
const MIN_ENCRYPTED_KEY_BYTES = 256;
const MAX_ENCRYPTED_KEY_BYTES = 512;
/** The recipient is named by a key identifier the signer does not use. KMS sends 32 bytes. */
const MAX_KEY_IDENTIFIER_BYTES = 64;
/** The encrypted content may arrive in pieces. KMS sends one; OpenSSL sends two for 48 bytes. */
const MAX_CONTENT_SEGMENTS = 16;
/** The deepest element of the expected structure sits ten levels down */
const MAX_DEPTH = 12;

// Identifier bytes of the ASN.1 elements this structure uses. Bit 0x20 marks an element that
// contains other elements ("constructed"); 0x80 marks a tag whose meaning comes from its
// position in the enclosing structure ("context-specific", written [0], [1] in ASN.1).
const INTEGER = 0x02;
const OCTET_STRING = 0x04;
const NULL = 0x05;
const OBJECT_IDENTIFIER = 0x06;
const SEQUENCE = 0x30;
const SET = 0x31;
const CONTEXT_0_PRIMITIVE = 0x80;
const CONTEXT_0 = 0xa0;
const CONTEXT_1 = 0xa1;

// Object identifiers, as their encoded content bytes.
/** 1.2.840.113549.1.7.3, id-envelopedData (RFC 5652, section 6.1) */
const OID_ENVELOPED_DATA = Buffer.from("2a864886f70d010703", "hex");
/** 1.2.840.113549.1.7.1, id-data (RFC 5652, section 4) */
const OID_DATA = Buffer.from("2a864886f70d010701", "hex");
/** 1.2.840.113549.1.1.7, id-RSAES-OAEP (RFC 4055, section 4.1) */
const OID_RSAES_OAEP = Buffer.from("2a864886f70d010107", "hex");
/** 1.2.840.113549.1.1.8, id-mgf1 (RFC 4055, section 2.2) */
const OID_MGF1 = Buffer.from("2a864886f70d010108", "hex");
/** 2.16.840.1.101.3.4.2.1, id-sha256 (RFC 4055, section 2.1) */
const OID_SHA256 = Buffer.from("608648016503040201", "hex");
/** 2.16.840.1.101.3.4.1.42, id-aes256-CBC (RFC 3565, section 4.1) */
const OID_AES_256_CBC = Buffer.from("60864801650304012a", "hex");

/** The three values the envelope carries. All are ciphertext or public. */
export interface RecipientEnvelope {
  /** The AES-256 key, encrypted to the recipient's RSA key with RSA-OAEP (SHA-256) */
  encryptedKey: Uint8Array;
  /** Initialisation vector of the AES-256-CBC encryption, 16 bytes */
  iv: Uint8Array;
  /** The plaintext, padded and encrypted with AES-256-CBC */
  ciphertext: Uint8Array;
}

/** An element that contains other elements, while the reader is inside it */
interface Scope {
  /** Offset one past the last content byte, or null when the length is not stated up front */
  end: number | null;
}

/**
 * Reads ASN.1 elements from a buffer, front to back, with every length checked against the
 * element that encloses it.
 *
 * Elements are encoded as identifier, length, content. KMS uses the Basic Encoding Rules, in
 * which a constructed element may leave its length open ("indefinite": length byte 0x80) and
 * end with two zero bytes instead. Both forms are read. Other freedoms of those rules are
 * refused because neither KMS nor OpenSSL uses them: identifiers longer than one byte, and
 * lengths written with more bytes than needed.
 */
class BerReader {
  private pos = 0;
  /** The enclosing elements, outermost first */
  private readonly scopes: Scope[] = [];

  constructor(private readonly bytes: Uint8Array) {}

  /** Identifier byte of the next element, without consuming it */
  peek(): number {
    if (this.pos >= this.limit()) throw this.error("ends early");
    return this.bytes[this.pos];
  }

  /**
   * Step into a constructed element. `indefinite` says whether its length may be left open.
   * Returns the scope to pass to `leave`.
   */
  enter(identifier: number, what: string, indefinite: boolean): Scope {
    if (this.scopes.length >= MAX_DEPTH) throw this.error("is nested too deeply");
    const length = this.header(identifier, what);
    if (length === null && !indefinite) throw this.error(`has an open-ended length for ${what}`);
    const scope: Scope = {end: length === null ? null : this.pos + length};
    this.scopes.push(scope);
    return scope;
  }

  /** True when nothing is left inside `scope` */
  atEnd(scope: Scope): boolean {
    if (scope.end !== null) return this.pos === scope.end;
    // An open-ended element ends with two zero bytes
    return this.pos + 2 <= this.limit() && this.bytes[this.pos] === 0 && this.bytes[this.pos + 1] === 0;
  }

  /** Step out of `scope`. Anything left inside it is an error: the structure allows no extras. */
  leave(scope: Scope, what: string): void {
    if (this.scopes.at(-1) !== scope) throw this.error("is read out of order");
    if (!this.atEnd(scope)) throw this.error(`has unexpected data at the end of ${what}`);
    this.scopes.pop();
    if (scope.end === null) this.pos += 2;
  }

  /** Read an element that holds bytes, not other elements. Returns a view of its content. */
  primitive(identifier: number, what: string, minLength: number, maxLength: number): Uint8Array {
    const length = this.header(identifier, what);
    if (length === null) throw this.error(`has an open-ended length for ${what}`);
    if (length < minLength || length > maxLength) throw this.error(`has ${what} of ${length} bytes`);
    const content = this.bytes.subarray(this.pos, this.pos + length);
    this.pos += length;
    return content;
  }

  /** Read an element whose content must be exactly `expected` */
  exactly(identifier: number, what: string, expected: Uint8Array): void {
    const content = this.primitive(identifier, what, expected.length, expected.length);
    if (!Buffer.from(content.buffer, content.byteOffset, content.byteLength).equals(expected)) {
      throw this.error(`has a different ${what}`);
    }
  }

  /** The whole buffer must have been read */
  finish(): void {
    if (this.scopes.length !== 0) throw this.error("is read out of order");
    if (this.pos !== this.bytes.length) throw this.error("has bytes after its end");
  }

  /** Where the innermost enclosing element with a stated length ends */
  private limit(): number {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const end = this.scopes[i].end;
      if (end !== null) return end;
    }
    return this.bytes.length;
  }

  /** Consume identifier and length. Returns the content length, or null when it is left open. */
  private header(identifier: number, what: string): number | null {
    const limit = this.limit();
    if (this.pos + 2 > limit) throw this.error(`ends before ${what}`);
    const found = this.bytes[this.pos];
    if (found !== identifier) {
      throw this.error(`has element 0x${hexByte(found)} where ${what} (0x${hexByte(identifier)}) is expected`);
    }
    const first = this.bytes[this.pos + 1];
    let length: number | null;
    let headerBytes = 2;
    if (first < 0x80) {
      length = first;
    } else if (first === 0x80) {
      // Only an element that contains other elements can be open-ended
      if ((identifier & 0x20) === 0) throw this.error(`has an open-ended length for ${what}`);
      length = null;
    } else if (first === 0x81) {
      if (this.pos + 3 > limit) throw this.error(`ends before ${what}`);
      length = this.bytes[this.pos + 2];
      // The one-byte form exists for lengths below 128
      if (length < 0x80) throw this.error(`has an over-long length for ${what}`);
      headerBytes = 3;
    } else if (first === 0x82) {
      if (this.pos + 4 > limit) throw this.error(`ends before ${what}`);
      length = (this.bytes[this.pos + 2] << 8) | this.bytes[this.pos + 3];
      if (length < 0x100) throw this.error(`has an over-long length for ${what}`);
      headerBytes = 4;
    } else {
      // Three or more length bytes: larger than any message KMS sends
      throw this.error(`has an unsupported length for ${what}`);
    }
    this.pos += headerBytes;
    if (length !== null && this.pos + length > limit) throw this.error(`has ${what} running past its container`);
    return length;
  }

  private error(problem: string): Error {
    return new Error(`KMS recipient envelope ${problem} (at byte ${this.pos})`);
  }
}

/**
 * Parse `CiphertextForRecipient`. Accepts exactly this, and refuses everything else:
 *
 * ```
 * ContentInfo SEQUENCE                                        length stated or open
 *   contentType OID            id-envelopedData
 *   content [0]                                               length stated or open
 *     EnvelopedData SEQUENCE                                  length stated or open
 *       version INTEGER        2
 *       recipientInfos SET     exactly one member
 *         KeyTransRecipientInfo SEQUENCE
 *           version INTEGER    2
 *           rid [0]            subjectKeyIdentifier, 1 to 64 bytes, not used
 *           keyEncryptionAlgorithm SEQUENCE
 *             OID              id-RSAES-OAEP
 *             SEQUENCE         hashFunc [0] SHA-256, maskGenFunc [1] MGF1 with SHA-256
 *           encryptedKey OCTET STRING   256 to 512 bytes
 *       encryptedContentInfo SEQUENCE                         length stated or open
 *         contentType OID      id-data
 *         contentEncryptionAlgorithm SEQUENCE
 *           OID                id-aes256-CBC
 *           OCTET STRING       IV, 16 bytes
 *         encryptedContent [0] one string, or a constructed string of 1 to 16 pieces
 * ```
 *
 * The result is views into `bytes`, not copies.
 */
export function parseRecipientEnvelope(bytes: Uint8Array): RecipientEnvelope {
  if (bytes.length === 0) throw new Error("KMS recipient envelope is empty");
  if (bytes.length > MAX_ENVELOPE_BYTES) {
    throw new Error(`KMS recipient envelope is ${bytes.length} bytes, more than the ${MAX_ENVELOPE_BYTES} KMS sends`);
  }
  const reader = new BerReader(bytes);

  const contentInfo = reader.enter(SEQUENCE, "the outer sequence", true);
  reader.exactly(OBJECT_IDENTIFIER, "content type (enveloped data)", OID_ENVELOPED_DATA);
  const content = reader.enter(CONTEXT_0, "the content", true);
  const envelopedData = reader.enter(SEQUENCE, "the enveloped data", true);
  reader.exactly(INTEGER, "version (2)", VERSION_2);

  // One recipient, named by key identifier. An originator field, a recipient named by
  // certificate, a recipient of another kind and a second recipient all fail here.
  const recipients = reader.enter(SET, "the recipient set", false);
  const recipient = reader.enter(SEQUENCE, "the recipient", false);
  reader.exactly(INTEGER, "recipient version (2)", VERSION_2);
  reader.primitive(CONTEXT_0_PRIMITIVE, "the recipient key identifier", 1, MAX_KEY_IDENTIFIER_BYTES);
  const keyAlgorithm = reader.enter(SEQUENCE, "the key encryption algorithm", false);
  reader.exactly(OBJECT_IDENTIFIER, "key encryption algorithm (RSA-OAEP)", OID_RSAES_OAEP);
  const oaep = reader.enter(SEQUENCE, "the RSA-OAEP parameters", false);
  const hash = reader.enter(CONTEXT_0, "the RSA-OAEP hash", false);
  sha256Identifier(reader);
  reader.leave(hash, "the RSA-OAEP hash");
  const maskGeneration = reader.enter(CONTEXT_1, "the RSA-OAEP mask generation function", false);
  const mgf1 = reader.enter(SEQUENCE, "the mask generation function", false);
  reader.exactly(OBJECT_IDENTIFIER, "mask generation function (MGF1)", OID_MGF1);
  sha256Identifier(reader);
  reader.leave(mgf1, "the mask generation function");
  reader.leave(maskGeneration, "the RSA-OAEP mask generation function");
  // A third parameter would be an OAEP label. KMS sends none, and none is used to decrypt.
  reader.leave(oaep, "the RSA-OAEP parameters");
  reader.leave(keyAlgorithm, "the key encryption algorithm");
  const encryptedKey = reader.primitive(
    OCTET_STRING,
    "the encrypted key",
    MIN_ENCRYPTED_KEY_BYTES,
    MAX_ENCRYPTED_KEY_BYTES
  );
  reader.leave(recipient, "the recipient");
  reader.leave(recipients, "the recipient set");

  const encryptedContentInfo = reader.enter(SEQUENCE, "the encrypted content information", true);
  reader.exactly(OBJECT_IDENTIFIER, "encrypted content type (data)", OID_DATA);
  const contentAlgorithm = reader.enter(SEQUENCE, "the content encryption algorithm", false);
  reader.exactly(OBJECT_IDENTIFIER, "content encryption algorithm (AES-256-CBC)", OID_AES_256_CBC);
  const iv = reader.primitive(OCTET_STRING, "the initialisation vector", AES_BLOCK_BYTES, AES_BLOCK_BYTES);
  reader.leave(contentAlgorithm, "the content encryption algorithm");

  // The encrypted content is a byte string under tag [0]. KMS has sent it both ways the
  // encoding allows: as one string, and as a constructed string made of pieces.
  let ciphertext: Uint8Array;
  if (reader.peek() === CONTEXT_0_PRIMITIVE) {
    ciphertext = reader.primitive(CONTEXT_0_PRIMITIVE, "the encrypted content", AES_BLOCK_BYTES, MAX_CONTENT_BYTES);
  } else {
    const pieces: Uint8Array[] = [];
    let total = 0;
    const encryptedContent = reader.enter(CONTEXT_0, "the encrypted content", true);
    while (!reader.atEnd(encryptedContent)) {
      if (pieces.length >= MAX_CONTENT_SEGMENTS) throw new Error("KMS recipient envelope has too many content pieces");
      const piece = reader.primitive(OCTET_STRING, "a piece of encrypted content", 1, MAX_CONTENT_BYTES);
      total += piece.length;
      if (total > MAX_CONTENT_BYTES) throw new Error("KMS recipient envelope has too much encrypted content");
      pieces.push(piece);
    }
    reader.leave(encryptedContent, "the encrypted content");
    ciphertext = pieces.length === 1 ? pieces[0] : Buffer.concat(pieces);
  }
  if (ciphertext.length === 0 || ciphertext.length % AES_BLOCK_BYTES !== 0) {
    throw new Error("KMS recipient envelope has encrypted content that is not a whole number of AES blocks");
  }

  // Unprotected attributes would follow here. KMS sends none.
  reader.leave(encryptedContentInfo, "the encrypted content information");
  reader.leave(envelopedData, "the enveloped data");
  reader.leave(content, "the content");
  reader.leave(contentInfo, "the outer sequence");
  reader.finish();
  return {encryptedKey, iv, ciphertext};
}

const VERSION_2 = Uint8Array.of(2);

/**
 * `SEQUENCE { id-sha256, NULL }`. KMS writes the NULL; OpenSSL leaves it out. RFC 4055
 * section 2.1 requires a reader to take both as the same thing.
 */
function sha256Identifier(reader: BerReader): void {
  const algorithm = reader.enter(SEQUENCE, "a hash algorithm", false);
  reader.exactly(OBJECT_IDENTIFIER, "hash algorithm (SHA-256)", OID_SHA256);
  if (!reader.atEnd(algorithm)) reader.primitive(NULL, "the hash algorithm parameters", 0, 0);
  reader.leave(algorithm, "a hash algorithm");
}

/**
 * Decrypt `CiphertextForRecipient` with the private key whose public half was in the
 * attestation document. Returns the plaintext KMS released; the caller zeroes it after use.
 *
 * The envelope has no integrity protection of its own: CBC mode does not detect a modified
 * ciphertext. It does not need one here. It arrives inside the TLS session with KMS, and what
 * comes out is a bundle data key that is then checked by the bundle's own authenticated
 * encryption.
 */
export function openRecipientEnvelope(envelope: Uint8Array, privateKey: KeyObject): Uint8Array {
  const {encryptedKey, iv, ciphertext} = parseRecipientEnvelope(envelope);
  const modulusBits = privateKey.asymmetricKeyDetails?.modulusLength;
  if (privateKey.asymmetricKeyType !== "rsa" || modulusBits === undefined) {
    throw new Error("KMS recipient envelope needs an RSA private key to open");
  }
  if (encryptedKey.length !== modulusBits / 8) {
    throw new Error(`KMS recipient envelope is encrypted to an RSA key of ${encryptedKey.length * 8} bits, not ours`);
  }

  let contentKey: Buffer | undefined;
  try {
    try {
      // `oaepHash` sets the hash; OpenSSL then uses the same hash inside MGF1
      contentKey = privateDecrypt(
        {key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256"},
        encryptedKey
      );
    } catch {
      // OpenSSL's message names the primitive only; say what it means here
      throw new Error("KMS recipient envelope is not encrypted to this signer's key");
    }
    if (contentKey.length !== AES_256_KEY_BYTES) {
      throw new Error("KMS recipient envelope carries a content key that is not an AES-256 key");
    }
    const decipher = createDecipheriv("aes-256-cbc", contentKey, iv);
    let head: Buffer | undefined;
    let tail: Buffer | undefined;
    try {
      head = decipher.update(ciphertext);
      // Removes the padding of RFC 5652 section 6.3 and throws if it is malformed
      tail = decipher.final();
      // Joined by hand: a helper would leave a second copy of the plaintext in a pooled buffer
      const plaintext = new Uint8Array(head.length + tail.length);
      plaintext.set(head);
      plaintext.set(tail, head.length);
      return plaintext;
    } catch {
      throw new Error("KMS recipient envelope content does not decrypt");
    } finally {
      head?.fill(0);
      tail?.fill(0);
    }
  } finally {
    contentKey?.fill(0);
  }
}

/** How many element headers `describeEnvelopeStructure` lists at most */
const MAX_DESCRIBED_ELEMENTS = 64;

/**
 * The outline of an envelope for an error message: each element's offset, identifier and
 * length, and the value of object identifiers and one-byte integers. No other content, so no
 * key material and no ciphertext. It is what someone needs to see when KMS sends a structure
 * this parser refuses, and it is safe to log.
 *
 * Lenient where the parser is strict, because its input is whatever the parser refused; it
 * stops at the first thing it cannot follow.
 */
export function describeEnvelopeStructure(bytes: Uint8Array): string {
  const parts: string[] = [];
  /** Where each enclosing element ends; null for an open-ended one */
  const ends: (number | null)[] = [];
  let pos = 0;
  while (pos + 2 <= bytes.length && parts.length < MAX_DESCRIBED_ELEMENTS && pos < MAX_ENVELOPE_BYTES) {
    // Step out of every enclosing element that ends here
    while (ends.length > 0 && ends.at(-1) === pos) ends.pop();
    const identifier = bytes[pos];
    const first = bytes[pos + 1];
    if (identifier === 0 && first === 0) {
      // The two zero bytes that end an open-ended element
      if (ends.pop() !== null) break;
      parts.push(`${pos}:end`);
      pos += 2;
      continue;
    }
    let length: number | null;
    let headerBytes = 2;
    if (first < 0x80) {
      length = first;
    } else if (first === 0x80) {
      length = null;
    } else if (first === 0x81 && pos + 3 <= bytes.length) {
      length = bytes[pos + 2];
      headerBytes = 3;
    } else if (first === 0x82 && pos + 4 <= bytes.length) {
      length = (bytes[pos + 2] << 8) | bytes[pos + 3];
      headerBytes = 4;
    } else {
      break;
    }

    const constructed = (identifier & 0x20) !== 0;
    let text = `${pos}:${hexByte(identifier)}/${length === null ? "open" : length}`;
    const contentStart = pos + headerBytes;
    if (length !== null && contentStart + length > bytes.length) break;
    if (constructed) {
      // Walk into it: its members are listed next
      if (ends.length >= MAX_DEPTH) break;
      ends.push(length === null ? null : contentStart + length);
      pos = contentStart;
    } else {
      if (length === null) break;
      const showValue = identifier === OBJECT_IDENTIFIER ? length <= 16 : identifier === INTEGER && length === 1;
      if (showValue) text += `=${Buffer.from(bytes.subarray(contentStart, contentStart + length)).toString("hex")}`;
      pos = contentStart + length;
    }
    parts.push(text);
  }
  return `${bytes.length} bytes: ${parts.join(" ")}${pos < bytes.length ? " ..." : ""}`;
}

function hexByte(value: number): string {
  return value.toString(16).padStart(2, "0");
}
