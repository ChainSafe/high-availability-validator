import {Type} from "@chainsafe/ssz";
import {DomainType, Root, Version, phase0, ssz} from "@lodestar/types";

// Same as `@lodestar/state-transition` `computeDomain` / `computeSigningRoot`.
// Copied because `@lodestar/state-transition@1.50.1` is not installable from npm
// (its published manifest contains an unresolved `catalog:` dependency).
// SPEC: 02 says signing roots reuse `@lodestar/state-transition`; swap to it when ported into the monorepo.

export const ZERO_HASH = new Uint8Array(32);

export function computeForkDataRoot(currentVersion: Version, genesisValidatorsRoot: Root): Uint8Array {
  const forkData: phase0.ForkData = {currentVersion, genesisValidatorsRoot};
  return ssz.phase0.ForkData.hashTreeRoot(forkData);
}

/** Domain for `domainType` and `forkVersion` */
export function computeDomain(domainType: DomainType, forkVersion: Version, genesisValidatorsRoot: Root): Uint8Array {
  const forkDataRoot = computeForkDataRoot(forkVersion, genesisValidatorsRoot);
  const domain = new Uint8Array(32);
  domain.set(domainType, 0);
  domain.set(forkDataRoot.slice(0, 28), 4);
  return domain;
}

/** Root of the object-domain tree */
export function computeSigningRoot<T>(type: Type<T>, sszObject: T, domain: Uint8Array): Uint8Array {
  const domainWrappedObject: phase0.SigningData = {objectRoot: type.hashTreeRoot(sszObject), domain};
  return ssz.phase0.SigningData.hashTreeRoot(domainWrappedObject);
}
