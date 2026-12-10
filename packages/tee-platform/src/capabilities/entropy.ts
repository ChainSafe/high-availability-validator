import type {Trust} from "./trust.js";

export interface PlatformEntropy {
  /** Seed material for the application's CSPRNG. */
  seed(bytes: number): Promise<Uint8Array>;
  trust: Trust;
}
