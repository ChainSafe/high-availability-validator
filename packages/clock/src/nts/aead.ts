import crypto from "node:crypto";

// AEAD_AES_SIV_CMAC_256 (RFC 5297), the one algorithm every NTS server must support
// (RFC 8915 4.1.5). Nothing here implements a cipher: both directions are OpenSSL's AES-SIV,
// reached through `node:crypto`. OpenSSL names it by the size of each of its two AES keys.

/** IANA AEAD registry number (RFC 5297 section 6) */
export const AEAD_AES_SIV_CMAC_256 = 15;
/** K_LEN (RFC 5297 6.1): an AES-128 CMAC key, then an AES-128 CTR key */
export const SIV_KEY_BYTES = 32;
/** The synthetic IV that precedes the ciphertext */
export const SIV_TAG_BYTES = 16;

const OPENSSL_CIPHER = "aes-128-siv";

/**
 * Returns `V || C`. The S2V input is (associated data, nonce, plaintext): the nonce is "the
 * string immediately preceding the plaintext" (RFC 5297 section 3).
 */
export function sivEncrypt(
  key: Uint8Array,
  associatedData: Uint8Array,
  nonce: Uint8Array,
  plaintext: Uint8Array
): Buffer {
  assertInputs(key, nonce);
  return seal(key, [associatedData, nonce], plaintext);
}

/** Takes `V || C`. Throws unless it is authentic; no plaintext leaves this function otherwise. */
export function sivDecrypt(key: Uint8Array, associatedData: Uint8Array, nonce: Uint8Array, output: Uint8Array): Buffer {
  assertInputs(key, nonce);
  if (output.length < SIV_TAG_BYTES) throw new Error("AEAD output is shorter than its tag");
  try {
    return open(key, [associatedData, nonce], output);
  } catch {
    throw new Error("AEAD authentication failed");
  }
}

// `@types/node` declares `setAAD`, `getAuthTag` and `setAuthTag` for the GCM, CCM, OCB and
// ChaCha20-Poly1305 names only. OpenSSL's SIV takes the same calls.

function seal(key: Uint8Array, components: readonly Uint8Array[], plaintext: Uint8Array): Buffer {
  const cipher = crypto.createCipheriv(OPENSSL_CIPHER, key, null) as unknown as crypto.CipherGCM;
  // Each call is one S2V component
  for (const component of components) cipher.setAAD(component);
  // Always called, also for an empty plaintext: this is where OpenSSL computes the tag
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([cipher.getAuthTag(), ciphertext]);
}

function open(key: Uint8Array, components: readonly Uint8Array[], output: Uint8Array): Buffer {
  const decipher = crypto.createDecipheriv(OPENSSL_CIPHER, key, null) as unknown as crypto.DecipherGCM;
  decipher.setAuthTag(output.subarray(0, SIV_TAG_BYTES));
  for (const component of components) decipher.setAAD(component);
  return Buffer.concat([decipher.update(output.subarray(SIV_TAG_BYTES)), decipher.final()]);
}

function assertInputs(key: Uint8Array, nonce: Uint8Array): void {
  if (key.length !== SIV_KEY_BYTES) throw new Error(`AES-SIV-CMAC-256 key must be ${SIV_KEY_BYTES} bytes`);
  // N_MIN (RFC 5297 6.1)
  if (nonce.length < 1) throw new Error("AES-SIV nonce must not be empty");
}

function hex(text: string): Buffer {
  return Buffer.from(text, "hex");
}

// RFC 5297 Appendix A.2: two associated-data components, a nonce, a plaintext
const A2_KEY = hex("7f7e7d7c7b7a797877767574737271704041424344454647" + "48494a4b4c4d4e4f");
const A2_AD = [
  hex("00112233445566778899aabbccddeeffdeaddadadeaddadaffeeddccbbaa99887766554433221100"),
  hex("102030405060708090a0"),
  hex("09f911029d74e35bd84156c5635688c0"),
];
const A2_PLAINTEXT = hex(
  "7468697320697320736f6d6520706c61696e7465787420746f20656e637279707420" + "7573696e67205349562d414553"
);
const A2_OUTPUT = hex(
  "7bdb6e3b432667eb06f4d14bff2fbd0f" +
    "cb900f2fddbe404326601965c889bf17dba77ceb094fa663b7a3f748ba8af829ea64ad544a272e9c485b62a3fd5c0d"
);

let verified = false;

/**
 * Fails unless this runtime's OpenSSL reproduces RFC 5297 A.2 in both directions and refuses a
 * modified tag. Run before the first key is used: a Node build without AES-SIV, or with a
 * different idea of it, must not produce or accept a single packet.
 */
export function assertAesSivCmac256(): void {
  if (verified) return;
  let encrypted: Buffer;
  let decrypted: Buffer;
  try {
    encrypted = seal(A2_KEY, A2_AD, A2_PLAINTEXT);
    decrypted = open(A2_KEY, A2_AD, A2_OUTPUT);
  } catch (e) {
    throw new Error(`This Node.js build has no usable AES-SIV (${OPENSSL_CIPHER}): ${(e as Error).message}`);
  }
  if (!encrypted.equals(A2_OUTPUT) || !decrypted.equals(A2_PLAINTEXT)) {
    throw new Error("This Node.js build's AES-SIV does not reproduce RFC 5297 Appendix A.2");
  }
  const forged = Buffer.from(A2_OUTPUT);
  forged[0] ^= 1;
  let accepted = true;
  try {
    open(A2_KEY, A2_AD, forged);
  } catch {
    accepted = false;
  }
  if (accepted) throw new Error("This Node.js build's AES-SIV accepted a modified tag");
  verified = true;
}
