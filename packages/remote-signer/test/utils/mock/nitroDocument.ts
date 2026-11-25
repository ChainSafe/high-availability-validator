import {randomBytes} from "node:crypto";
import {AttestOptions} from "../../../src/platform/interface.js";
import {CborValue, decodeCbor, encodeCbor} from "../cbor.js";

// A made-up Nitro attestation document for tests: the layout AWS documents ("Verifying the
// root of trust": a COSE_Sign1 structure under CBOR tag 18 whose payload is the document), with
// a signature of zeros and no certificates worth the name. It proves nothing and real KMS
// would refuse it. The fake KMS of the tests reads the public key out of it, as KMS does.

/** CBOR tag 18: COSE_Sign1 */
const COSE_SIGN1_TAG = 0xd2;
/** The protected header `{1: -35}`: signed with ECDSA and SHA-384 */
const PROTECTED_HEADER = Uint8Array.of(0xa1, 0x01, 0x38, 0x22);
const PCR_BYTES = 48;

export interface FakeNitroDocument {
  /** DER SubjectPublicKeyInfo, if the caller asked for one to be included */
  publicKey?: Uint8Array;
  nonce?: Uint8Array;
  /** PCR index to value. All zeros here, as for an enclave in debug mode. */
  pcrs: Map<number, Uint8Array>;
}

export function encodeFakeNitroDocument(opts: AttestOptions): Uint8Array {
  const document = new Map<string | number, CborValue>([
    ["module_id", "i-0123456789abcdef0-enc0123456789abcdef"],
    ["timestamp", Date.now()],
    ["digest", "SHA384"],
    [
      "pcrs",
      new Map<string | number, CborValue>([0, 1, 2, 3, 4, 8].map((index) => [index, new Uint8Array(PCR_BYTES)])),
    ],
    ["certificate", randomBytes(64)],
    ["cabundle", [randomBytes(64)]],
    ["public_key", opts.publicKey ?? null],
    ["user_data", null],
    ["nonce", opts.nonce ?? null],
  ]);
  const signature = new Uint8Array(96);
  const coseSign1 = encodeCbor([PROTECTED_HEADER, new Map(), encodeCbor(document), signature]);
  return new Uint8Array(Buffer.concat([Buffer.from([COSE_SIGN1_TAG]), coseSign1]));
}

/** Reads back what `encodeFakeNitroDocument` wrote. Throws on anything else. */
export function decodeFakeNitroDocument(bytes: Uint8Array): FakeNitroDocument {
  const coseSign1 = decodeCbor(bytes);
  if (!Array.isArray(coseSign1) || coseSign1.length !== 4 || !(coseSign1[2] instanceof Uint8Array)) {
    throw new Error("Not a COSE_Sign1 structure");
  }
  const document = decodeCbor(coseSign1[2]);
  if (!(document instanceof Map) || document.get("digest") !== "SHA384") {
    throw new Error("Not an attestation document");
  }
  const publicKey = document.get("public_key");
  const nonce = document.get("nonce");
  const pcrs = document.get("pcrs");
  if (!(pcrs instanceof Map)) throw new Error("Attestation document has no PCRs");
  return {
    publicKey: publicKey instanceof Uint8Array ? publicKey : undefined,
    nonce: nonce instanceof Uint8Array ? nonce : undefined,
    pcrs: pcrs as Map<number, Uint8Array>,
  };
}
