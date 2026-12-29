import {PubkeyHex} from "../types.js";

/** Bytes of a leanXMSS public key (orb-devnet-0 / Izar). */
export const XMSS_PUBKEY_SIZE = 40;
/** Bytes of the message leanXMSS signs: 32-byte signing root padded with 8 zero bytes. */
export const XMSS_MESSAGE_SIZE = 40;
/** Zero-byte prefix prepended to 40-byte XMSS pubkeys to form 48-byte beacon IDs. */
export const XMSS_DEPOSIT_PREFIX_LENGTH = 8;
export const XMSS_DEPOSIT_PREFIX_HEX = "0000000000000000";

/** Bytes of a VRF value (secret, leaf, or Merkle node). */
export const VRF_VALUE_SIZE = 40;
/** Depth of a validator's leanVRF Merkle tree. */
export const VRF_TREE_DEPTH = 32;
/** Serialized byte size of an Izar VRFProof: (VRF_TREE_DEPTH + 1) * VRF_VALUE_SIZE = 1320 bytes. */
export const VRF_PROOF_SIZE = (VRF_TREE_DEPTH + 1) * VRF_VALUE_SIZE;

/** Max XMSS duty entries kept in the sliding window per key record. */
export const XMSS_LEAF_WINDOW = 64;

/** Pad a 32-byte signing root with trailing zero bytes to the 40-byte leanXMSS message size. */
export function xmssMessage(signingRoot: Uint8Array): Uint8Array {
  if (signingRoot.length !== 32) {
    throw new Error(`Expected 32-byte signing root, got ${signingRoot.length}`);
  }
  const message = new Uint8Array(XMSS_MESSAGE_SIZE);
  message.set(signingRoot);
  return message;
}

/** Prefix a 40-byte XMSS pubkey with 8 zero bytes to form the 48-byte validator beacon ID. */
export function toValidatorPubkey(xmssPubkey: Uint8Array): Uint8Array {
  if (xmssPubkey.length !== XMSS_PUBKEY_SIZE) {
    throw new Error(`Expected ${XMSS_PUBKEY_SIZE}-byte XMSS pubkey, got ${xmssPubkey.length}`);
  }
  const out = new Uint8Array(XMSS_DEPOSIT_PREFIX_LENGTH + XMSS_PUBKEY_SIZE);
  out.set(xmssPubkey, XMSS_DEPOSIT_PREFIX_LENGTH);
  return out;
}

const XMSS_PUBKEY_HEX = /^0x[0-9a-fA-F]{80}$/;
const BEACON_XMSS_PUBKEY_HEX = /^0x0000000000000000([0-9a-fA-F]{80})$/;

/**
 * Normalize either a 40-byte leanXMSS pubkey (`0x<80 hex>`) or its zero-prefixed 48-byte beacon ID
 * (`0x0000000000000000<80 hex>`) to the canonical lowercase 40-byte `PubkeyHex`, or null if neither.
 */
export function asCanonicalXmssPubkey(pubkey: string): PubkeyHex | null {
  if (XMSS_PUBKEY_HEX.test(pubkey)) return pubkey.toLowerCase();
  const match = BEACON_XMSS_PUBKEY_HEX.exec(pubkey);
  return match !== null ? `0x${match[1].toLowerCase()}` : null;
}
