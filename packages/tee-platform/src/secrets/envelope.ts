/**
 * The on-wire form of every secret. Not secret itself and may come from an untrusted source.
 * `name` and `version` are bound as AEAD associated data, so one secret cannot be swapped for
 * another. Nothing local stops a host replaying an older valid envelope: rotation is safe only
 * if the old key is disabled, or the expected version comes from the external store.
 */
export interface SecretEnvelope {
  /** Secret type, for example "signer-keys". */
  name: string;
  version: number;
  /** Which `PlatformKey` opens it. Each secret may use its own key, and so its own release policy. */
  keyRef: string;
  wrappedDataKey: Uint8Array;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
}
