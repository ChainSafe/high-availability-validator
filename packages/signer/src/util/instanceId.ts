import {toHex} from "@lodestar/utils";

/** 16 lowercase hex chars from 8 random bytes. Identifies one signer process (03c). */
export function randomInstanceId(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(8))).slice(2);
}
