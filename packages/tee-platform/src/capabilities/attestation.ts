/** Evidence formats this package knows. A `PlatformKeyService` lists the ones it accepts. */
export const EVIDENCE_FORMATS = ["nitro-cose", "sev-snp-report", "tdx-quote", "gcp-confidential-space-token"] as const;

export type EvidenceFormat = (typeof EVIDENCE_FORMATS)[number];

export interface Evidence {
  format: EvidenceFormat;
  data: Uint8Array;
}

export interface AttestOptions {
  /** Key the verifier should encrypt to. */
  publicKey?: Uint8Array;
  nonce?: Uint8Array;
}

export interface PlatformAttestation {
  /** Empty on a platform with no attestation. */
  formats: readonly EvidenceFormat[];
  /**
   * Evidence bound to the key and nonce. The platform owns the binding layout (named fields on
   * Nitro, 64 raw bytes on SNP and TDX, token nonces on Confidential Space). Throws if the
   * platform has no attestation.
   */
  attest(opts: AttestOptions): Promise<Evidence>;
}
