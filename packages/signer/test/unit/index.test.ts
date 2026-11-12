import {describe, expect, it} from "vitest";
import * as signer from "../../src/index.js";

describe("@lodestar/signer entry point", () => {
  it("exports SignerCore, the memory backends, the store init helper and the protection", () => {
    expect(typeof signer.SignerCore.init).toBe("function");
    expect(typeof signer.MemorySlashingStore).toBe("function");
    expect(typeof signer.MemoryHistoryStore).toBe("function");
    expect(typeof signer.initSlashingStore).toBe("function");
    expect(typeof signer.StoreSlashingProtection).toBe("function");
    expect(signer.SignerErrorCode.SLASHING_REFUSED).toBe("SLASHING_REFUSED");
    expect(signer.AttestedStatus.unknown).toBe(2);
    expect(signer.KeyScheme.bls12381).toBe("bls12381");
  });

  it("exports the spec constants", () => {
    expect(signer.BLOCK_WINDOW).toBe(8);
    expect(signer.ATTESTATION_WINDOW).toBe(64);
    expect(signer.FUTURE_TOLERANCE_MS).toBe(2000);
    expect(signer.TIME_SAMPLE_MAX_AGE_MS).toBe(60_000);
    expect(signer.DEFAULT_STORE_TIMEOUT_MS).toBe(2000);
    expect(signer.HISTORY_FLUSH_INTERVAL_MS).toBe(12_000);
    expect(signer.HISTORY_BUFFER_MAX).toBe(100_000);
    expect(signer.HISTORY_PRUNE_INTERVAL_MS).toBe(3_600_000);
  });
});
