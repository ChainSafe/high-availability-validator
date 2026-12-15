import type {SecretEnvelope} from "./envelope.js";

/** Where an envelope is stored. One implementation per location, not per platform. Untrusted. */
export interface SecretSource {
  fetch(name: string): Promise<SecretEnvelope>;
}
