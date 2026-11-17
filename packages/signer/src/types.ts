import {Root, phase0} from "@lodestar/types";

/** 0x-prefixed, lowercase */
export type PubkeyHex = string;

export enum KeyScheme {
  bls12381 = "bls12381",
  // post-quantum schemes added later
}

export interface PublicKeyInfo {
  pubkey: PubkeyHex;
  scheme: KeyScheme;
}

export interface KeyMaterial {
  scheme: KeyScheme;
  secretKey: Uint8Array;
  // No pubkey field: SignerCore always derives it from the secret key.
}

/**
 * Claims from the caller, as in the Web3Signer API. Checked, never used to
 * build the signature.
 */
export interface ForkInfo {
  fork: phase0.Fork;
  genesisValidatorsRoot: Root;
}

export type Signature = Uint8Array;

export interface SignerStatus {
  ready: boolean;
  keyCount: number;
}
