import {KeyObject, constants, createCipheriv, publicEncrypt, randomBytes} from "node:crypto";

// Builds what AWS KMS returns in `CiphertextForRecipient`, for the fake KMS of the tests. The
// layout copies, element for element, the two real responses in AWS's own tests
// (`test/fixtures/kmsEnvelopes.ts`); `cms.test.ts` checks that it does. Test code only: the
// signer never encodes CMS.

export interface KmsEnvelopeOptions {
  /**
   * How the encrypted content is written. KMS has sent both: "constructed" is an open-ended
   * string made of pieces, "primitive" a single string with its length stated.
   */
  content?: "constructed" | "primitive";
  /** Size of each piece of a constructed content string. Default: everything in one piece, as KMS. */
  pieceBytes?: number;
  /** Drop this many bytes from the end of the encrypted content. Makes an invalid message. */
  truncateContent?: number;
  /** Add an optional field of the CMS syntax that KMS does not send */
  extra?: "oaepLabel" | "originatorInfo" | "unprotectedAttributes";
}

const OID_ENVELOPED_DATA = "2a864886f70d010703";
const OID_DATA = "2a864886f70d010701";
const OID_RSAES_OAEP = "2a864886f70d010107";
const OID_MGF1 = "2a864886f70d010108";
const OID_P_SPECIFIED = "2a864886f70d010109";
const OID_SHA256 = "608648016503040201";
const OID_AES_256_CBC = "60864801650304012a";

/** An element with its length stated */
function der(identifier: number, ...content: Uint8Array[]): Buffer {
  const body = Buffer.concat(content);
  let header: number[];
  if (body.length < 0x80) header = [identifier, body.length];
  else if (body.length < 0x100) header = [identifier, 0x81, body.length];
  else header = [identifier, 0x82, body.length >> 8, body.length & 0xff];
  return Buffer.concat([Buffer.from(header), body]);
}

/** An element with an open-ended length: it ends with two zero bytes */
function openEnded(identifier: number, ...content: Uint8Array[]): Buffer {
  return Buffer.concat([Buffer.from([identifier, 0x80]), ...content, Buffer.from([0, 0])]);
}

function oid(hex: string): Buffer {
  return der(0x06, Buffer.from(hex, "hex"));
}

/** `SEQUENCE { id-sha256, NULL }`: KMS writes the NULL */
function sha256Identifier(): Buffer {
  return der(0x30, oid(OID_SHA256), der(0x05));
}

/**
 * CMS EnvelopedData as KMS sends it: `plaintext` under a random AES-256 key in CBC mode, that
 * key encrypted to `publicKey` with RSA-OAEP (SHA-256, MGF1 with SHA-256).
 */
export function encodeKmsEnvelope(
  publicKey: KeyObject,
  plaintext: Uint8Array,
  opts: KmsEnvelopeOptions = {}
): Uint8Array {
  const contentKey = randomBytes(32);
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", contentKey, iv);
  let ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  if (opts.truncateContent !== undefined) ciphertext = ciphertext.subarray(0, ciphertext.length - opts.truncateContent);
  const encryptedKey = publicEncrypt(
    {key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256"},
    contentKey
  );

  const oaepParameters = [
    der(0xa0, sha256Identifier()),
    der(0xa1, der(0x30, oid(OID_MGF1), sha256Identifier())),
    ...(opts.extra === "oaepLabel"
      ? [der(0xa2, der(0x30, oid(OID_P_SPECIFIED), der(0x04, Buffer.from("label"))))]
      : []),
  ];
  const recipient = der(
    0x30,
    der(0x02, Buffer.from([2])),
    // The recipient's key identifier: 32 bytes in KMS's responses. What KMS derives it from is not known.
    der(0x80, randomBytes(32)),
    der(0x30, oid(OID_RSAES_OAEP), der(0x30, ...oaepParameters)),
    der(0x04, encryptedKey)
  );

  let encryptedContent: Buffer;
  if (opts.content === "primitive") {
    encryptedContent = der(0x80, ciphertext);
  } else {
    const pieceBytes = opts.pieceBytes ?? ciphertext.length;
    const pieces: Buffer[] = [];
    for (let start = 0; start < ciphertext.length; start += pieceBytes) {
      pieces.push(der(0x04, ciphertext.subarray(start, start + pieceBytes)));
    }
    encryptedContent = openEnded(0xa0, ...pieces);
  }

  const envelopedData = openEnded(
    0x30,
    der(0x02, Buffer.from([2])),
    ...(opts.extra === "originatorInfo" ? [der(0xa0)] : []),
    der(0x31, recipient),
    openEnded(0x30, oid(OID_DATA), der(0x30, oid(OID_AES_256_CBC), der(0x04, iv)), encryptedContent),
    ...(opts.extra === "unprotectedAttributes" ? [der(0xa1, der(0x30, oid(OID_DATA), der(0x31, der(0x05))))] : [])
  );
  return new Uint8Array(openEnded(0x30, oid(OID_ENVELOPED_DATA), openEnded(0xa0, envelopedData)));
}
