import {createRequire} from "node:module";
import {VRF_TREE_DEPTH, VRF_VALUE_SIZE} from "./constants.js";
import {serializeVrfProof} from "./izarTypes.js";

/**
 * Isolated leanXMSS + leanVRF backend interface.
 *
 * Keeps the `leanVM` native binding behind a thin adapter so upgrading from `leanVM 0.24`
 * (`orb-devnet-0`) to `leanVM 0.25+` (`orb-devnet-1`) touches only this file, and allows unit
 * tests to inject a deterministic mock backend without requiring AVX-512 hardware.
 */

export interface LeanXmssKey {
  publicKey(): Uint8Array;
  firstLeaf(): number;
  lastLeaf(): number;
  /** Sign a 40-byte `xmssMessage(signingRoot)` at `leafIndex`. */
  sign(message: Uint8Array, leafIndex: number): Promise<Uint8Array>;
}

export interface LeanVrfTree {
  root(): Uint8Array;
  firstSlot(): number;
  lastSlot(): number;
  /** Serialized 1320-byte `VRFProof` (33 × 40-byte chunks) for `slot`. */
  proofBytes(slot: number): Uint8Array;
}

export interface LeanPqBackend {
  pqXmssSeed(accountSeed: Uint8Array): Uint8Array;
  pqVrfSeed(accountSeed: Uint8Array): Uint8Array;
  generateXmssKey(xmssSeed: Uint8Array, firstLeaf: number, lastLeaf: number): Promise<LeanXmssKey>;
  xmssKeyFromCache(xmssSeed: Uint8Array, pubkey: Uint8Array, cache: Uint8Array): LeanXmssKey;
  buildVrfTree(vrfSeed: Uint8Array, firstSlot: number, lastSlot: number): Promise<LeanVrfTree>;
  vrfTreeFromCache(vrfSeed: Uint8Array, root: Uint8Array, cache: Uint8Array): LeanVrfTree;
}

interface NativeXmssKey {
  publicKey(): Uint8Array;
  firstLeaf(): number;
  lastLeaf(): number;
  sign(message: Uint8Array, leafIndex: number): Promise<Uint8Array>;
}

interface NativeVrfTree {
  root(): Uint8Array;
  firstSlot(): number;
  lastSlot(): number;
  proof(slot: number): Uint8Array[];
}

interface NativeLodestarPqAddon {
  xmss: {
    XmssSecretKey: {
      generate(seed: Uint8Array, firstLeaf: number, lastLeaf: number): Promise<NativeXmssKey>;
      fromCache(seed: Uint8Array, publicKey: Uint8Array, cache: Uint8Array): NativeXmssKey;
    };
    xmssSeedOfAccount(accountSeed: Uint8Array): Uint8Array;
    vrfSeedOfAccount(accountSeed: Uint8Array): Uint8Array;
  };
  vrf: {
    VrfTree: {
      build(seed: Uint8Array, firstSlot: number, lastSlot: number): Promise<NativeVrfTree>;
      fromCache(seed: Uint8Array, root: Uint8Array, cache: Uint8Array): NativeVrfTree;
    };
  };
}

const DEFAULT_NATIVE_PATH = "/usr/app/native/lodestar-pq-mainnet.node";

function wrapVrfTree(tree: NativeVrfTree): LeanVrfTree {
  return {
    root: () => new Uint8Array(tree.root()),
    firstSlot: () => tree.firstSlot(),
    lastSlot: () => tree.lastSlot(),
    proofBytes: (slot: number) => {
      const chunks = tree.proof(slot);
      if (chunks.length !== VRF_TREE_DEPTH + 1 || chunks.some((c) => c.length !== VRF_VALUE_SIZE)) {
        throw new Error(`Invalid VRF proof returned by native addon for slot ${slot}`);
      }
      return serializeVrfProof(chunks);
    },
  };
}

let cachedNativeBackend: LeanPqBackend | null = null;

/**
 * Load the prebuilt `@lodestar/native` `leanVM 0.24` N-API addon (`bindings-mainnet.node`).
 * Path defaults to `process.env.LODESTAR_PQ_NATIVE_PATH` or `/usr/app/native/lodestar-pq-mainnet.node`.
 */
export function loadNativeLeanPqBackend(nativePath?: string): LeanPqBackend {
  if (nativePath === undefined && cachedNativeBackend !== null) return cachedNativeBackend;
  const resolvedPath = nativePath ?? process.env.LODESTAR_PQ_NATIVE_PATH ?? DEFAULT_NATIVE_PATH;
  const require = createRequire(import.meta.url);
  const addon = require(resolvedPath) as NativeLodestarPqAddon;
  if (!addon?.xmss?.XmssSecretKey || !addon?.vrf?.VrfTree) {
    throw new Error(`Native addon at ${resolvedPath} does not export xmss.XmssSecretKey and vrf.VrfTree`);
  }
  const backend: LeanPqBackend = {
    pqXmssSeed: (accountSeed) => new Uint8Array(addon.xmss.xmssSeedOfAccount(accountSeed)),
    pqVrfSeed: (accountSeed) => new Uint8Array(addon.xmss.vrfSeedOfAccount(accountSeed)),
    generateXmssKey: (xmssSeed, firstLeaf, lastLeaf) =>
      addon.xmss.XmssSecretKey.generate(xmssSeed, firstLeaf, lastLeaf),
    xmssKeyFromCache: (xmssSeed, pubkey, cache) => addon.xmss.XmssSecretKey.fromCache(xmssSeed, pubkey, cache),
    buildVrfTree: async (vrfSeed, firstSlot, lastSlot) =>
      wrapVrfTree(await addon.vrf.VrfTree.build(vrfSeed, firstSlot, lastSlot)),
    vrfTreeFromCache: (vrfSeed, root, cache) => wrapVrfTree(addon.vrf.VrfTree.fromCache(vrfSeed, root, cache)),
  };
  if (nativePath === undefined) cachedNativeBackend = backend;
  return backend;
}
