import {notImplemented} from "../errors.js";
import type {PlatformKeyService} from "./key.js";
import type {SecretSource} from "./source.js";

/** What the owner declares for one secret. `T` is the same on every platform. */
export interface SecretSpec<T> {
  name: string;
  source: SecretSource;
  /** Parse and validate the plaintext. */
  decode(plaintext: Uint8Array): T;
}

/**
 * One encrypted secret of type `T`. The owner holds these and calls `open()`; it never touches
 * a key. Three things vary independently: where the envelope is stored (`SecretSource`), which
 * key opens it (`PlatformKey`, named by the envelope), and what is inside (`decode`).
 */
export class PlatformSecret<T> {
  constructor(
    protected readonly keys: PlatformKeyService,
    protected readonly spec: SecretSpec<T>
  ) {}

  get name(): string {
    return this.spec.name;
  }

  /**
   * 1. `spec.source.fetch(name)`; reject an envelope with another name.
   * 2. `keys.get(envelope.keyRef).unwrap(wrappedDataKey, context)`.
   * 3. AEAD-open the ciphertext with name and version as associated data; zero the data key.
   * 4. `spec.decode(plaintext)`.
   */
  async open(): Promise<T> {
    throw notImplemented(`open secret ${this.spec.name}`);
  }
}
