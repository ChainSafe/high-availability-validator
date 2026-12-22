import {PublicKeyInfo, Signer} from "@lodestar/signer";

/** Where validator keys come from. Sources are an open decision: see #34 */
export interface KeySource {
  readonly name: string;
  /** Adds every key it holds to `signer` and returns what it added. Zeroes its own buffers. */
  load(signer: Signer, signal: AbortSignal): Promise<PublicKeyInfo[]>;
}

/**
 * Loads keys from every source into the `Signer` before `Validator.init` reads `signer.publicKeys()`.
 *
 * Not implemented: see #34
 */
export async function loadKeys(signer: Signer, sources: KeySource[], signal: AbortSignal): Promise<PublicKeyInfo[]> {
  const loaded: PublicKeyInfo[] = [];
  for (const source of sources) {
    loaded.push(...(await source.load(signer, signal)));
  }
  return loaded;
}
