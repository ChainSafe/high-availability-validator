import {Epoch, Root, Version, phase0} from "@lodestar/types";
import {LeanVrfTree, LeanXmssKey} from "./pq/backend.js";

/** 0x-prefixed, lowercase */
export type PubkeyHex = string;

export enum KeyScheme {
  bls12381 = "bls12381",
  leanXmss = "leanxmss",
}

export interface PublicKeyInfo {
  pubkey: PubkeyHex;
  scheme: KeyScheme;
}

export interface BlsKeyMaterial {
  scheme: KeyScheme.bls12381;
  secretKey: Uint8Array;
  // No pubkey field: Signer always derives it from the secret key.
}

export interface LeanXmssKeyMaterial {
  scheme: KeyScheme.leanXmss;
  xmssKey: LeanXmssKey;
  vrfTree: LeanVrfTree;
}

export type KeyMaterial = BlsKeyMaterial | LeanXmssKeyMaterial;

/** Post-quantum fork parameters (Izar / `PQ_FORK_*`) when not yet present in `@lodestar/config`. */
export interface PqNetworkConfig {
  forkEpoch: Epoch;
  forkVersion: Version;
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
