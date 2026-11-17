import {toHex} from "@lodestar/utils";
import {INSTANCE_ID_BYTES} from "../constants.js";

export const INSTANCE_ID_REGEX = new RegExp(`^[0-9a-f]{${INSTANCE_ID_BYTES * 2}}$`);

/** Lowercase hex of `INSTANCE_ID_BYTES` random bytes. Identifies one signer process (03c). */
export function randomInstanceId(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(INSTANCE_ID_BYTES))).slice(2);
}
