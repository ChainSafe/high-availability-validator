import {Root} from "@lodestar/types";
import {byteArrayEquals} from "@lodestar/utils";

export function isZeroRoot(root: Root): boolean {
  return root.every((b) => b === 0);
}

/** Equal and non-zero. A zero root means "signed something unknown" and never matches. */
export function isEqualNonZeroRoot(a: Root, b: Root): boolean {
  return !isZeroRoot(a) && byteArrayEquals(a, b);
}
