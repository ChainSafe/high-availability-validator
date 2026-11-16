import {AggregateAndProof, Epoch, Root, Slot, Version, altair, bellatrix, gloas, heze, phase0} from "@lodestar/types";
import {AttestedStatus} from "./slashingProtection/types.js";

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

/** Decrypted key. Keystore decryption is the application's job. */
export interface KeyMaterial {
  scheme: KeyScheme;
  secretKey: Uint8Array;
  // No pubkey field: SignerCore always derives it from the secret key.
}

/**
 * Claims from the caller, as in the Web3Signer API. Checked, never used to build the signature.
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

export interface Signer {
  /** Reject new calls, final history flush, stop timers. Does not close the stores. */
  close(): Promise<void>;
  status(): SignerStatus;

  /**
   * Derives the public key from the secret.
   * Idempotent for an identical key. Copies the secret; caller zeroes its buffer.
   */
  addKey(key: KeyMaterial): PublicKeyInfo;
  /** Removes the key from memory. Store records are kept. Returns false if unknown. */
  removeKey(pubkey: PubkeyHex): boolean;
  publicKeys(): PublicKeyInfo[];

  // Slashable
  signBlock(
    pubkey: PubkeyHex,
    header: phase0.BeaconBlockHeader,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature>;
  signAttestation(
    pubkey: PubkeyHex,
    data: phase0.AttestationData,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature>;

  // Guarded
  signExecutionPayloadEnvelope(
    pubkey: PubkeyHex,
    envelope: gloas.ExecutionPayloadEnvelope,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature>;
  signPayloadAttestation(
    pubkey: PubkeyHex,
    data: gloas.PayloadAttestationData,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature>;
  signProposerPreferences(
    pubkey: PubkeyHex,
    preferences: gloas.ProposerPreferences,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature>;

  // Standard
  signAggregationSlot(pubkey: PubkeyHex, slot: Slot, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature>;
  signAggregateAndProof(
    pubkey: PubkeyHex,
    aggregateAndProof: AggregateAndProof,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature>;
  signRandaoReveal(pubkey: PubkeyHex, epoch: Epoch, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature>;
  signSyncCommitteeMessage(
    pubkey: PubkeyHex,
    slot: Slot,
    beaconBlockRoot: Root,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature>;
  signSyncCommitteeSelectionProof(
    pubkey: PubkeyHex,
    data: altair.SyncAggregatorSelectionData,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature>;
  signContributionAndProof(
    pubkey: PubkeyHex,
    contributionAndProof: altair.ContributionAndProof,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature>;
  signInclusionList(
    pubkey: PubkeyHex,
    inclusionList: heze.InclusionList,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature>;

  // Exit
  signVoluntaryExit(
    pubkey: PubkeyHex,
    exit: phase0.VoluntaryExit,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature>;

  // Fixed domain
  signValidatorRegistration(
    pubkey: PubkeyHex,
    registration: bellatrix.ValidatorRegistrationV1,
    signingRoot?: Root
  ): Promise<Signature>;
  signBuilderRequestAuth(pubkey: PubkeyHex, auth: gloas.BuilderRequestAuth, signingRoot?: Root): Promise<Signature>;
  signDeposit(
    pubkey: PubkeyHex,
    message: phase0.DepositMessage,
    genesisForkVersion: Version,
    signingRoot?: Root
  ): Promise<Signature>;

  /**
   * Did this key attest with target `epoch`, according to the store (03)?
   * One result per pubkey, same order. Unknown pubkey → rejects KEY_NOT_FOUND.
   */
  attested(epoch: Epoch, pubkeys: PubkeyHex[]): Promise<AttestedStatus[]>;
}
