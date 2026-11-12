/** 32 byte root filled with `n` (n = 0 → zero root) */
export function root(n: number): Uint8Array {
  return new Uint8Array(32).fill(n);
}

export const ZERO_ROOT = root(0);

export function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function fromUtf8(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

export const PUBKEY_A = "0x" + "a1".repeat(48);
export const PUBKEY_B = "0x" + "b2".repeat(48);
