import {Epoch, Root, Slot} from "@lodestar/types";
import {PubkeyHex} from "../types.js";

export interface CheckAndSetResult {
  /** true: this call wrote a new entry (compare-and-swap succeeded). false: an identical entry already existed. */
  wrote: boolean;
}

export enum AttestedStatus {
  no = 0,
  yes = 1,
  /** Epoch is below the record's window */
  unknown = 2,
}

export interface SlashingProtection {
  /** Throws SLASHING_REFUSED | STORE_UNAVAILABLE */
  checkAndSetBlock(pubkey: PubkeyHex, slot: Slot, signingRoot: Root): Promise<CheckAndSetResult>;
  /** Throws SLASHING_REFUSED | STORE_UNAVAILABLE */
  checkAndSetAttestation(
    pubkey: PubkeyHex,
    source: Epoch,
    target: Epoch,
    signingRoot: Root
  ): Promise<CheckAndSetResult>;
  /** Read-only. Throws STORE_UNAVAILABLE. */
  hasAttestedInEpoch(pubkey: PubkeyHex, epoch: Epoch): Promise<AttestedStatus>;
}
