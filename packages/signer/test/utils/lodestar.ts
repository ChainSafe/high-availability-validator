import {PublicKey, Signature, verify} from "@chainsafe/blst";
import {Type} from "@chainsafe/ssz";
import {BeaconConfig, ChainConfig, createBeaconConfig} from "@lodestar/config";
import {DomainType, Root, Slot, Version, phase0, ssz} from "@lodestar/types";
import {ForkInfo} from "../../src/types.js";
import {GVR} from "./signer.js";

// Test-side reference computations, written independently of src/ (same algorithm as
// `@lodestar/state-transition` `computeSigningRoot` / `computeDomain`, which is not installable at 1.50.1).

export function refSigningRoot<T>(type: Type<T>, value: T, domain: Uint8Array): Uint8Array {
  return ssz.phase0.SigningData.hashTreeRoot({objectRoot: type.hashTreeRoot(value), domain});
}

export function refComputeDomain(
  domainType: DomainType,
  forkVersion: Version,
  genesisValidatorsRoot: Root
): Uint8Array {
  const forkDataRoot = ssz.phase0.ForkData.hashTreeRoot({currentVersion: forkVersion, genesisValidatorsRoot});
  return Uint8Array.from([...domainType, ...forkDataRoot.slice(0, 28)]);
}

export function beaconConfig(chainConfig: ChainConfig): BeaconConfig {
  return createBeaconConfig(chainConfig, GVR);
}

/** fork_info as Lodestar's external signer client sends it: fork at the signing slot */
export function forkInfoAt(config: BeaconConfig, slot: Slot): ForkInfo {
  const f = config.getForkInfo(slot);
  const fork: phase0.Fork = {previousVersion: f.prevVersion, currentVersion: f.version, epoch: f.epoch};
  return {fork, genesisValidatorsRoot: GVR};
}

export function forkInfoWithVersion(version: Version, genesisValidatorsRoot: Root = GVR): ForkInfo {
  return {fork: {previousVersion: version, currentVersion: version, epoch: 0}, genesisValidatorsRoot};
}

export function verifySignature(pubkeyHex: string, signingRoot: Uint8Array, signature: Uint8Array): boolean {
  return verify(signingRoot, PublicKey.fromHex(pubkeyHex), Signature.fromBytes(signature, true));
}
