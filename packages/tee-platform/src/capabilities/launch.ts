/**
 * Launch parameters come in two kinds: unmeasured (untrusted operator input, on every platform)
 * and measured (part of the attested identity, absent on Nitro Enclaves).
 */
export interface PlatformLaunch {
  /** Untrusted operator input, opaque to the platform. The application parses and validates it. */
  config(): Promise<Uint8Array>;
  /** Values covered by the attestation, where the platform has them. */
  measured?(): Promise<Record<string, string>>;
}
